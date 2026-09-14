import { vi } from "vitest";

// NOTE: a stand-in for the browser's SerialPort built on the real Web Streams
// implementation, so that stream locks behave as they do in Chromium:
// close() rejects while readable/writable is locked, reads reject when the
// device is removed, and (as in the spec) `readable`/`writable` are recreated
// lazily after the previous stream was cancelled, aborted or errored while the
// port stays open.
export class FakeSerialPort extends EventTarget {
	readonly written: Uint8Array[] = [];
	readonly openCalls: SerialOptions[] = [];
	closeCallCount = 0;
	failOpenWith: unknown = undefined;
	failCloseWith: unknown = undefined;
	failWriteWith: unknown = undefined;
	info: SerialPortInfo = { usbVendorId: 0x2341, usbProductId: 0x0043 };

	private currentReadable: ReadableStream<Uint8Array> | null = null;
	private currentWritable: WritableStream<Uint8Array> | null = null;
	private controller: ReadableStreamDefaultController<Uint8Array> | null = null;
	private opened = false;

	get isOpen(): boolean {
		return this.opened;
	}

	get readable(): ReadableStream<Uint8Array> | null {
		if (!this.opened) return null;
		if (!this.currentReadable) {
			this.currentReadable = new ReadableStream<Uint8Array>({
				start: (controller) => {
					this.controller = controller;
				},
				cancel: () => {
					this.currentReadable = null;
					this.controller = null;
				},
			});
		}
		return this.currentReadable;
	}

	get writable(): WritableStream<Uint8Array> | null {
		if (!this.opened) return null;
		if (!this.currentWritable) {
			this.currentWritable = new WritableStream<Uint8Array>({
				write: async (chunk) => {
					if (this.failWriteWith !== undefined) {
						this.currentWritable = null;
						throw this.failWriteWith;
					}
					this.written.push(new Uint8Array(chunk));
				},
				abort: () => {
					this.currentWritable = null;
				},
				close: () => {
					this.currentWritable = null;
				},
			});
		}
		return this.currentWritable;
	}

	async open(options: SerialOptions): Promise<void> {
		if (this.failOpenWith !== undefined) throw this.failOpenWith;
		if (this.opened) {
			throw new DOMException("The port is already open.", "InvalidStateError");
		}
		this.opened = true;
		this.openCalls.push(options);
	}

	async close(): Promise<void> {
		this.closeCallCount++;
		if (!this.opened) {
			throw new DOMException(
				"The port is already closed.",
				"InvalidStateError",
			);
		}
		if (this.currentReadable?.locked || this.currentWritable?.locked) {
			throw new DOMException(
				"Cannot close a port while its streams are locked.",
				"InvalidStateError",
			);
		}
		if (this.failCloseWith !== undefined) throw this.failCloseWith;
		await this.currentReadable?.cancel().catch(() => {});
		await this.currentWritable?.abort().catch(() => {});
		this.reset();
	}

	getInfo(): SerialPortInfo {
		return this.info;
	}

	forget(): Promise<void> {
		return Promise.resolve();
	}

	emit(data: Uint8Array | string): void {
		if (!this.opened) throw new Error("port is not open");
		// NOTE: touch the getter so a stream exists even if nobody has read yet.
		void this.readable;
		this.controller?.enqueue(
			typeof data === "string" ? new TextEncoder().encode(data) : data,
		);
	}

	endReadable(): void {
		this.controller?.close();
		this.currentReadable = null;
		this.controller = null;
	}

	failReadable(error: unknown): void {
		void this.readable;
		this.controller?.error(error);
		this.currentReadable = null;
		this.controller = null;
	}

	// NOTE: mirrors what Chromium does when the USB cable is pulled: pending
	// reads reject, the port becomes closed and a "disconnect" event fires.
	simulateDeviceRemoval(): void {
		this.failReadable(
			new DOMException("The device has been lost.", "NetworkError"),
		);
		this.reset();
		this.dispatchEvent(new Event("disconnect"));
	}

	asSerialPort(): SerialPort {
		return this as unknown as SerialPort;
	}

	private reset(): void {
		this.currentReadable = null;
		this.currentWritable = null;
		this.controller = null;
		this.opened = false;
	}
}

export const createFakeSerial = (
	requestPortImpl: () => Promise<SerialPort> = () =>
		Promise.reject(new Error("requestPort not configured")),
) => {
	const requestPort = vi.fn(requestPortImpl);
	const getPorts = vi.fn(() => Promise.resolve([] as SerialPort[]));
	const target = new EventTarget();
	const serial = {
		requestPort,
		getPorts,
		addEventListener: target.addEventListener.bind(target),
		removeEventListener: target.removeEventListener.bind(target),
		dispatchEvent: target.dispatchEvent.bind(target),
	} as unknown as Serial;
	return { serial, requestPort, getPorts };
};

export const userCancelledError = () =>
	new DOMException("No port selected by the user.", "NotFoundError");

export const deferred = <T>() => {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
};

export const flushMicrotasks = () => new Promise<void>((r) => setTimeout(r, 0));

export const decodeAll = (chunks: Uint8Array[]) =>
	chunks.map((chunk) => new TextDecoder().decode(chunk));
