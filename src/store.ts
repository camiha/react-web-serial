import {
	DEFAULT_MAX_RECEIVED_DATA_COUNT,
	RECEIVE_DATA_FLUSH_INTERVAL_MS,
} from "./constants";
import { isUserCancelledError, toError } from "./errors";
import {
	initialState,
	type SerialReducerAction,
	serialReducer,
} from "./reducer";
import type {
	SerialReceivedDataEntry,
	SerialReducerState,
	StartSubscribeOptions,
	UseSerialPortParams,
} from "./types";

export interface SerialStoreOptions {
	// NOTE: pass `null` to model a browser without Web Serial, or a fake for tests.
	// When omitted, `navigator.serial` is used if present.
	serial?: Serial | null;
	flushIntervalMs?: number;
}

interface ReadSession {
	reader: ReadableStreamDefaultReader<Uint8Array>;
	abort: AbortController;
	done: Promise<void>;
}

const textEncoder = new TextEncoder();

const resolveSerial = (): Serial | null =>
	typeof navigator !== "undefined" && "serial" in navigator
		? navigator.serial
		: null;

// NOTE: this class owns everything with a lifecycle that must outlive a React
// render: the port, the read loop and its reader lock, the write queue, the
// flush timer and the "disconnect" listener. React observes `getSnapshot()`
// through useSyncExternalStore and forwards commands; it holds no serial state.
// State transitions stay in the pure `serialReducer`; the store only decides
// when to dispatch. The constructor must stay free of side effects because
// StrictMode runs the provider's useState initializer twice.
export class SerialStore {
	readonly isAvailable: boolean;

	private readonly serial: Serial | null;
	private readonly flushIntervalMs: number;
	private state: SerialReducerState = initialState;
	private readonly listeners = new Set<() => void>();

	private connectAbort: AbortController | null = null;
	private disconnecting: Promise<void> | null = null;
	private reading: ReadSession | null = null;
	private writeQueue: Promise<unknown> = Promise.resolve();

	private pending: SerialReceivedDataEntry[] = [];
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
	getSnapshot = (): SerialReducerState => this.state;

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};

	connect = async (params?: UseSerialPortParams): Promise<void> => {
		// NOTE: same as before the store existed: a connect while connecting or
		// connected is silently ignored.
		if (this.connectAbort || this.state.port) return;

		if (!this.serial) {
			this.dispatch({
				type: "CONNECT_ERROR",
				error: new Error("Web Serial API is not available in this browser"),
			});
			return;
		}
		if (!params?.options) {
			this.dispatch({
				type: "CONNECT_ERROR",
				error: new Error("SerialOptions are required: pass to connect()"),
			});
			return;
		}

		const abort = new AbortController();
		this.connectAbort = abort;
		this.dispatch({ type: "CONNECT_START" });

		try {
			const port = await this.serial.requestPort(params.requestOptions);
			await port.open(params.options);

			if (abort.signal.aborted) {
				// NOTE: disconnect() was called while the chooser was open; the state
				// is already reset, so just give the port back.
				await port.close().catch(() => {});
				return;
			}

			port.addEventListener("disconnect", this.handleDeviceDisconnect);
			this.dispatch({ type: "CONNECT_SUCCESS", port });
		} catch (err) {
			if (abort.signal.aborted) return;
			if (isUserCancelledError(err)) {
				this.dispatch({ type: "CONNECT_CANCEL" });
				return;
			}
			this.dispatch({
				type: "CONNECT_ERROR",
				error: toError(err, "Failed to connect"),
			});
		} finally {
			if (this.connectAbort === abort) this.connectAbort = null;
		}
	};

	disconnect = (): Promise<void> => {
		if (this.connectAbort) {
			this.connectAbort.abort();
			this.connectAbort = null;
			this.dispatch({ type: "CONNECT_ABORT" });
			return Promise.resolve();
		}
		// NOTE: a disconnect issued while one is in flight joins it, so a double
		// click cannot call close() twice.
		if (this.disconnecting) return this.disconnecting;

		const port = this.state.port;
		if (!port) return Promise.resolve();

		this.disconnecting = this.closePort(port).finally(() => {
			this.disconnecting = null;
		});
		return this.disconnecting;
	};

	private async closePort(port: SerialPort): Promise<void> {
		// NOTE: close() rejects with InvalidStateError while readable or writable
		// is locked, so release the reader and drain queued writes first.
		await this.stopSubscribe();
		await this.writeQueue;
		try {
			await port.close();
		} catch (err) {
			// NOTE: the device may have been removed meanwhile; the "disconnect"
			// handler has already reset the state and there is nothing to report.
			if (this.state.port !== port) return;
			this.dispatch({
				type: "DISCONNECT_ERROR",
				error: toError(err, "Failed to disconnect"),
			});
			return;
		}
		if (this.state.port !== port) return;
		port.removeEventListener("disconnect", this.handleDeviceDisconnect);
		this.writeQueue = Promise.resolve();
		this.dispatch({ type: "DISCONNECT_SUCCESS" });
	}

	write = (data: string | Uint8Array): Promise<boolean> => {
		const port = this.state.port;
		if (!port?.writable) {
			this.dispatch({
				type: "WRITE_ERROR",
				error: new Error("Port is not writable"),
			});
			return Promise.resolve(false);
		}
		const bytes = typeof data === "string" ? textEncoder.encode(data) : data;

		const result = this.writeQueue.then(async () => {
			// NOTE: re-check at run time; the port may have gone while queued.
			if (this.state.port !== port || !port.writable) {
				this.dispatch({
					type: "WRITE_ERROR",
					error: new Error("Port is not writable"),
				});
				return false;
			}
			// NOTE: acquire the writer per write and release it right after, so the
			// writable stream is never left locked between writes.
			const writer = port.writable.getWriter();
			try {
				await writer.write(bytes);
				return true;
			} catch (err) {
				this.dispatch({
					type: "WRITE_ERROR",
					error: toError(err, "Failed to write data"),
				});
				return false;
			} finally {
				writer.releaseLock();
			}
		});

		// NOTE: the queue must keep moving after a failed write; the error has
		// already been dispatched above.
		this.writeQueue = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	};

	startSubscribe = (options?: StartSubscribeOptions): void => {
		const maxCount =
			options?.maxReceivedDataCount ?? DEFAULT_MAX_RECEIVED_DATA_COUNT;
		const mode = options?.mode ?? "text";
		const port = this.state.port;

		// NOTE: while connecting the port is still null, so this guard covers
		// that case as well.
		if (!port?.readable) {
			this.dispatch({
				type: "SUBSCRIBE_REJECTED",
				error: new Error("Port is not connected or not readable"),
			});
			return;
		}
		if (this.reading) {
			this.dispatch({
				type: "SUBSCRIBE_REJECTED",
				error: new Error("Already subscribing"),
			});
			return;
		}

		let reader: ReadableStreamDefaultReader<Uint8Array>;
		try {
			reader = port.readable.getReader();
		} catch (err) {
			this.dispatch({
				type: "SUBSCRIBE_REJECTED",
				error: toError(err, "Failed to start subscribe"),
			});
			return;
		}

		const session: ReadSession = {
			reader,
			abort: new AbortController(),
			done: Promise.resolve(),
		};
		this.reading = session;
		this.pendingMaxCount = maxCount;
		this.dispatch({ type: "SUBSCRIBE_START" });
		session.done = this.readLoop(session, mode);
	};

	stopSubscribe = async (): Promise<void> => {
		const session = this.reading;
		if (!session) return;
		session.abort.abort();
		await session.reader.cancel().catch(() => {});
		await session.done;
	};

	clearReceivedData = (): void => {
		// NOTE: drop chunks waiting for the next flush too, so nothing received
		// before the clear shows up after it.
		this.discardPending();
		this.dispatch({ type: "CLEAR_RECEIVED_DATA" });
	};

	// NOTE: for the owner of the store (the provider on unmount).
	dispose = (): Promise<void> => this.disconnect();

	private async readLoop(
		session: ReadSession,
		mode: StartSubscribeOptions["mode"],
	): Promise<void> {
		const { reader, abort } = session;
		const decoder = mode === "text" ? new TextDecoder() : null;
		try {
			while (!abort.signal.aborted) {
				const { value, done } = await reader.read();
				if (done) break;
				if (value === undefined) continue;

				if (decoder) {
					const text = decoder.decode(value, { stream: true });
					// NOTE: an incomplete multi-byte sequence yields "" until the rest
					// arrives; skip it rather than publishing an empty entry.
					if (text)
						this.enqueue({ mode: "text", timestamp: new Date(), value: text });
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
				this.dispatch({
					type: "SUBSCRIBE_ERROR",
					error: toError(err, "Failed to read data"),
				});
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
			this.dispatch({ type: "SUBSCRIBE_FINISH" });
		}
	}

	private enqueue(entry: SerialReceivedDataEntry): void {
		this.pending.push(entry);
		// NOTE: keep the pending batch within the limit too, so a throttled timer
		// (hidden tab) cannot grow it past what the reducer would keep anyway.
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
		this.dispatch({
			type: "RECEIVE_DATA",
			entries,
			maxReceivedDataCount: this.pendingMaxCount,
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
		this.dispatch({ type: "PORT_DISCONNECTED" });
	};

	private dispatch(action: SerialReducerAction): void {
		const next = serialReducer(this.state, action);
		if (next === this.state) return;
		this.state = next;
		for (const listener of this.listeners) listener();
	}
}
