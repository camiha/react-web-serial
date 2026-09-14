import {
	DEFAULT_MAX_RECEIVED_DATA_COUNT,
	RECEIVE_DATA_FLUSH_INTERVAL_MS,
} from "./constants";
import { isUserCancelledError, SerialError, toError } from "./errors";
import type {
	SerialConnectionStatus,
	SerialConnectParams,
	SerialReceivedDataEntry,
	StartReadingOptions,
} from "./types";

export interface SerialStoreOptions {
	// NOTE: pass `null` to model a browser without Web Serial, or a fake for tests.
	// When omitted, `navigator.serial` is used if present.
	serial?: Serial | null;
	flushIntervalMs?: number;
}

export interface SerialStoreState {
	status: SerialConnectionStatus;
	port: SerialPort | null;
	isReading: boolean;
	isUserCancelled: boolean;
	receivedData: SerialReceivedDataEntry[];
	error: Error | null;
}

interface ReadSession {
	reader: ReadableStreamDefaultReader<Uint8Array>;
	abort: AbortController;
	done: Promise<void>;
}

const EMPTY_HISTORY: SerialReceivedDataEntry[] = [];

export const initialStoreState: SerialStoreState = {
	status: "idle",
	port: null,
	isReading: false,
	isUserCancelled: false,
	receivedData: EMPTY_HISTORY,
	error: null,
};

const textEncoder = new TextEncoder();

const resolveSerial = (): Serial | null =>
	typeof navigator !== "undefined" && "serial" in navigator
		? navigator.serial
		: null;

const appendTrimmed = (
	history: SerialReceivedDataEntry[],
	entries: SerialReceivedDataEntry[],
	max: number,
): SerialReceivedDataEntry[] => {
	const merged = [...history, ...entries];
	return merged.length > max ? merged.slice(merged.length - max) : merged;
};

// NOTE: an onChunk callback that throws must not take the read loop down with
// it. Surface the error the way the platform does for event handlers.
const reportCallbackError = (err: unknown): void => {
	if (typeof reportError === "function") {
		reportError(err);
		return;
	}
	console.error(err);
};

// NOTE: this class owns everything with a lifecycle that must outlive a React
// render: the port, the read loop and its reader lock, the write queue, the
// flush timer and the "disconnect" listener. React observes `getSnapshot()`
// through useSyncExternalStore and forwards commands; it holds no serial state.
// The constructor must stay free of side effects because StrictMode runs the
// provider's useState initializer twice.
export class SerialStore {
	readonly isAvailable: boolean;

	private readonly serial: Serial | null;
	private readonly flushIntervalMs: number;
	private state: SerialStoreState = initialStoreState;
	private readonly listeners = new Set<() => void>();

	private connectAbort: AbortController | null = null;
	private connecting: Promise<boolean> | null = null;
	private disconnecting: Promise<boolean> | null = null;
	private reading: ReadSession | null = null;
	private writeQueue: Promise<unknown> = Promise.resolve();

	private pending: SerialReceivedDataEntry[] = [];
	private nextEntryId = 0;
	private pendingMaxCount = DEFAULT_MAX_RECEIVED_DATA_COUNT;
	private flushTimer: ReturnType<typeof setTimeout> | null = null;

	constructor({
		serial,
		flushIntervalMs = RECEIVE_DATA_FLUSH_INTERVAL_MS,
	}: SerialStoreOptions = {}) {
		this.serial = serial === undefined ? resolveSerial() : serial;
		this.isAvailable = this.serial !== null;
		this.flushIntervalMs = flushIntervalMs;
	}

	// NOTE: arrow properties so they can be handed to useSyncExternalStore and
	// the context value as-is, without useCallback.
	getSnapshot = (): SerialStoreState => this.state;

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};

	// NOTE: ports the user has already granted access to, for reconnecting
	// without the chooser via connect({ port, options }).
	getPorts = (): Promise<SerialPort[]> =>
		this.serial ? this.serial.getPorts() : Promise.resolve([]);

	connect = (params?: SerialConnectParams): Promise<boolean> => {
		// NOTE: a connect() issued while one is in flight joins it instead of
		// failing, mirroring disconnect(). This absorbs a double click and
		// StrictMode's double-run of an effect that reconnects to a permitted port.
		if (this.connecting) return this.connecting;
		if (this.state.status !== "idle") {
			return this.fail(
				new SerialError(
					"invalid-state",
					`Cannot connect while ${this.state.status}`,
				),
			);
		}
		if (!params?.port && !this.serial) {
			return this.fail(
				new SerialError(
					"not-available",
					"Web Serial API is not available in this browser",
				),
			);
		}
		const options = params?.options;
		if (!options) {
			return this.fail(
				new SerialError(
					"options-required",
					"SerialOptions are required: pass them to useSerialPort() or connect()",
				),
			);
		}

		this.connecting = this.openPort(options, params).finally(() => {
			this.connecting = null;
		});
		return this.connecting;
	};

	private async openPort(
		options: SerialOptions,
		{ port: givenPort, requestOptions }: SerialConnectParams,
	): Promise<boolean> {
		const abort = new AbortController();
		this.connectAbort = abort;
		this.setState({
			status: "connecting",
			isUserCancelled: false,
			error: null,
		});

		try {
			const port =
				givenPort ??
				(await (this.serial as Serial).requestPort(requestOptions));
			await port.open(options);

			if (abort.signal.aborted) {
				// NOTE: disconnect() was called while the chooser was open; the state
				// is already idle, so just give the port back.
				await port.close().catch(() => {});
				return false;
			}

			port.addEventListener("disconnect", this.handleDeviceDisconnect);
			// NOTE: errors recorded while connecting (a mistimed write or
			// startReading) are about timing only, so a successful connect clears them.
			this.setState({ status: "connected", port, error: null });
			return true;
		} catch (err) {
			if (abort.signal.aborted) return false;
			if (isUserCancelledError(err)) {
				this.setState({ status: "idle", isUserCancelled: true });
				return false;
			}
			this.setState({
				status: "idle",
				error: toError(err, "Failed to connect"),
			});
			return false;
		} finally {
			if (this.connectAbort === abort) this.connectAbort = null;
		}
	}

	// NOTE: resolves true once the port is closed (or there was nothing to
	// close) and false when close() failed and the port is still open.
	disconnect = (): Promise<boolean> => {
		if (this.state.status === "connecting") {
			this.connectAbort?.abort();
			this.connectAbort = null;
			this.setState({ status: "idle", isUserCancelled: false, error: null });
			return Promise.resolve(true);
		}
		// NOTE: a disconnect issued while one is in flight joins it, so a double
		// click cannot call close() twice.
		if (this.disconnecting) return this.disconnecting;

		const port = this.state.port;
		if (this.state.status !== "connected" || !port) {
			return Promise.resolve(true);
		}

		this.setState({ status: "disconnecting" });
		this.disconnecting = this.closePort(port).finally(() => {
			this.disconnecting = null;
		});
		return this.disconnecting;
	};

	private async closePort(port: SerialPort): Promise<boolean> {
		// NOTE: close() rejects with InvalidStateError while readable or writable
		// is locked, so release the reader and drain queued writes first.
		await this.stopReading();
		await this.writeQueue;
		try {
			await port.close();
		} catch (err) {
			// NOTE: the device may have been removed meanwhile; the "disconnect"
			// handler has already reset the state and there is nothing to report.
			if (this.state.port !== port) return true;
			// NOTE: close() failed, so the port is most likely still open. Keep it
			// (and stay connected) so that disconnect() can be retried.
			this.setState({
				status: "connected",
				error: toError(err, "Failed to disconnect"),
			});
			return false;
		}
		if (this.state.port !== port) return true;
		port.removeEventListener("disconnect", this.handleDeviceDisconnect);
		this.writeQueue = Promise.resolve();
		this.setState({ status: "idle", port: null, error: null });
		return true;
	}

	write = (data: string | Uint8Array): Promise<boolean> => {
		const port = this.state.status === "connected" ? this.state.port : null;
		if (!port?.writable) {
			return this.fail(new SerialError("not-writable", "Port is not writable"));
		}
		const bytes = typeof data === "string" ? textEncoder.encode(data) : data;

		const result = this.writeQueue.then(async () => {
			// NOTE: re-check at run time; the port may have gone while queued.
			if (this.state.port !== port || !port.writable) {
				return this.fail(
					new SerialError("not-writable", "Port is not writable"),
				);
			}
			// NOTE: acquire the writer per write and release it right after, so the
			// writable stream is never left locked between writes.
			const writer = port.writable.getWriter();
			try {
				await writer.write(bytes);
				return true;
			} catch (err) {
				return this.fail(toError(err, "Failed to write data"));
			} finally {
				writer.releaseLock();
			}
		});

		// NOTE: the queue must keep moving after a failed write; the error has
		// already been recorded above.
		this.writeQueue = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	};

	startReading = (options: StartReadingOptions = {}): boolean => {
		const maxCount =
			options.maxReceivedDataCount ?? DEFAULT_MAX_RECEIVED_DATA_COUNT;
		const mode = options.mode ?? "text";
		const port = this.state.status === "connected" ? this.state.port : null;

		if (!port?.readable) {
			this.record(
				new SerialError(
					"not-connected",
					"Port is not connected or not readable",
				),
			);
			return false;
		}
		if (this.reading) {
			this.record(new SerialError("already-reading", "Already reading"));
			return false;
		}

		let reader: ReadableStreamDefaultReader<Uint8Array>;
		try {
			reader = port.readable.getReader();
		} catch (err) {
			this.record(toError(err, "Failed to start reading"));
			return false;
		}

		const session: ReadSession = {
			reader,
			abort: new AbortController(),
			done: Promise.resolve(),
		};
		this.reading = session;
		this.pendingMaxCount = maxCount;
		this.setState({ isReading: true, error: null });
		session.done = this.readLoop(session, mode, options.onChunk);
		return true;
	};

	stopReading = async (): Promise<void> => {
		const session = this.reading;
		if (!session) return;
		session.abort.abort();
		await session.reader.cancel().catch(() => {});
		await session.done;
	};

	clearError = (): void => {
		this.setState({ error: null });
	};

	clearReceivedData = (): void => {
		// NOTE: drop chunks waiting for the next flush too, so nothing received
		// before the clear shows up after it.
		this.discardPending();
		this.setState({ receivedData: EMPTY_HISTORY });
	};

	// NOTE: for the owner of the store (the provider on unmount).
	dispose = (): Promise<boolean> => this.disconnect();

	private async readLoop(
		session: ReadSession,
		mode: "text" | "binary",
		onChunk: StartReadingOptions["onChunk"],
	): Promise<void> {
		const { reader, abort } = session;
		const decoder = mode === "text" ? new TextDecoder() : null;
		try {
			while (!abort.signal.aborted) {
				const { value, done } = await reader.read();
				if (done) break;
				if (value === undefined) continue;

				if (onChunk) {
					try {
						onChunk(value);
					} catch (err) {
						reportCallbackError(err);
					}
				}

				if (decoder) {
					const text = decoder.decode(value, { stream: true });
					// NOTE: an incomplete multi-byte sequence yields "" until the rest
					// arrives; skip it rather than publishing an empty entry.
					if (text) {
						this.enqueue({ mode: "text", timestamp: new Date(), value: text });
					}
				} else {
					this.enqueue({
						mode: "binary",
						timestamp: new Date(),
						// NOTE: copy so that the entry does not alias a buffer the stream may reuse.
						value: new Uint8Array(value),
					});
				}
			}
		} catch (err) {
			if (!abort.signal.aborted) {
				this.record(toError(err, "Failed to read data"));
			}
		} finally {
			if (decoder) {
				const remaining = decoder.decode();
				if (remaining) {
					this.enqueue({
						mode: "text",
						timestamp: new Date(),
						value: remaining,
					});
				}
			}
			this.flush();
			reader.releaseLock();
			if (this.reading === session) this.reading = null;
			this.setState({ isReading: false });
		}
	}

	private enqueue(entry: Omit<SerialReceivedDataEntry, "id">): void {
		this.nextEntryId += 1;
		this.pending.push({
			...entry,
			id: this.nextEntryId,
		} as SerialReceivedDataEntry);
		// NOTE: keep the pending batch within the limit too, so a throttled timer
		// (hidden tab) cannot grow it past what flush() would keep anyway.
		if (this.pending.length > this.pendingMaxCount) {
			this.pending.splice(0, this.pending.length - this.pendingMaxCount);
		}
		if (this.flushTimer === null) {
			this.flushTimer = setTimeout(this.flush, this.flushIntervalMs);
		}
	}

	private readonly flush = (): void => {
		this.clearFlushTimer();
		if (this.pending.length === 0) return;
		const entries = this.pending;
		this.pending = [];
		this.setState({
			receivedData: appendTrimmed(
				this.state.receivedData,
				entries,
				this.pendingMaxCount,
			),
		});
	};

	private discardPending(): void {
		this.clearFlushTimer();
		this.pending = [];
	}

	private clearFlushTimer(): void {
		if (this.flushTimer !== null) {
			clearTimeout(this.flushTimer);
			this.flushTimer = null;
		}
	}

	// NOTE: fired by the browser when the device is removed. The port is already
	// closed at this point, so there is nothing to close, only state to reset.
	// `error` is kept on purpose: a read failure that preceded the event is the
	// most useful thing to show the user.
	private readonly handleDeviceDisconnect = (event: Event): void => {
		const port = this.state.port;
		if (!port || event.currentTarget !== port) return;
		port.removeEventListener("disconnect", this.handleDeviceDisconnect);

		const session = this.reading;
		if (session) {
			session.abort.abort();
			session.reader.cancel().catch(() => {});
		}
		this.writeQueue = Promise.resolve();
		this.setState({
			status: "idle",
			port: null,
			isReading: false,
			isUserCancelled: false,
		});
	};

	private record(error: Error): void {
		this.setState({ error });
	}

	private fail(error: Error): Promise<false> {
		this.record(error);
		return Promise.resolve(false);
	}

	// NOTE: skips the notification when nothing changed, so that a no-op such as
	// clearing an already empty history does not re-render subscribers.
	private setState(patch: Partial<SerialStoreState>): void {
		const changed = (Object.keys(patch) as (keyof SerialStoreState)[]).some(
			(key) => !Object.is(patch[key], this.state[key]),
		);
		if (!changed) return;
		this.state = { ...this.state, ...patch };
		for (const listener of this.listeners) listener();
	}
}
