import { describe, expect, it, vi } from "vitest";
import { SerialStore } from "./store";
import {
	createFakeSerial,
	decodeAll,
	deferred,
	FakeSerialPort,
	flushMicrotasks,
	userCancelledError,
} from "./test/fake-serial-port";

const setup = (port: FakeSerialPort = new FakeSerialPort()) => {
	const { serial, requestPort } = createFakeSerial(() =>
		Promise.resolve(port.asSerialPort()),
	);
	// NOTE: flush immediately so data tests do not depend on the frame interval.
	const store = new SerialStore({ serial, flushIntervalMs: 0 });
	return { store, port, requestPort };
};

const connected = async (port: FakeSerialPort = new FakeSerialPort()) => {
	const ctx = setup(port);
	await ctx.store.connect({ options: { baudRate: 9600 } });
	expect(ctx.store.getSnapshot().isConnected).toBe(true);
	return ctx;
};

const receivedValues = (store: SerialStore) =>
	store
		.getSnapshot()
		.receivedData.map((entry) =>
			entry.mode === "binary" ? Array.from(entry.value) : entry.value,
		);

describe("SerialStore", () => {
	describe("snapshot and subscription", () => {
		it("starts with the initial reducer state", () => {
			const { store } = setup();
			expect(store.getSnapshot()).toEqual({
				port: null,
				isConnecting: false,
				isConnected: false,
				isUserCancelled: false,
				isSubscribing: false,
				receivedData: [],
				error: null,
			});
		});

		it("returns the same reference until the state changes", () => {
			const { store } = setup();
			expect(store.getSnapshot()).toBe(store.getSnapshot());
		});

		it("notifies listeners on each state change and not after unsubscribing", async () => {
			const { store } = setup();
			const listener = vi.fn();
			const unsubscribe = store.subscribe(listener);
			await store.connect({ options: { baudRate: 9600 } });
			expect(listener).toHaveBeenCalledTimes(2); // CONNECT_START, CONNECT_SUCCESS
			unsubscribe();
			await store.disconnect();
			expect(listener).toHaveBeenCalledTimes(2);
		});

		it("isAvailable reflects whether a Serial instance exists", () => {
			expect(setup().store.isAvailable).toBe(true);
			expect(new SerialStore({ serial: null }).isAvailable).toBe(false);
		});
	});

	describe("connect", () => {
		it("requests a port, opens it and becomes connected", async () => {
			const { store, port, requestPort } = setup();
			await store.connect({
				options: { baudRate: 9600 },
				requestOptions: { filters: [{ usbVendorId: 0x2341 }] },
			});
			expect(requestPort).toHaveBeenCalledWith({
				filters: [{ usbVendorId: 0x2341 }],
			});
			expect(port.openCalls).toEqual([{ baudRate: 9600 }]);
			expect(store.getSnapshot()).toMatchObject({
				port: port.asSerialPort(),
				isConnecting: false,
				isConnected: true,
				error: null,
			});
		});

		it("records an error without requesting a port when options are missing", async () => {
			const { store, requestPort } = setup();
			await store.connect();
			expect(requestPort).not.toHaveBeenCalled();
			expect(store.getSnapshot().error?.message).toBe(
				"SerialOptions are required: pass to connect()",
			);
		});

		it("records an error when the Web Serial API is not available", async () => {
			const store = new SerialStore({ serial: null });
			await store.connect({ options: { baudRate: 9600 } });
			expect(store.getSnapshot().isConnected).toBe(false);
			expect(store.getSnapshot().error?.message).toBe(
				"Web Serial API is not available in this browser",
			);
		});

		it("sets isUserCancelled without an error when the chooser is dismissed", async () => {
			const { serial } = createFakeSerial(() =>
				Promise.reject(userCancelledError()),
			);
			const store = new SerialStore({ serial });
			await store.connect({ options: { baudRate: 9600 } });
			expect(store.getSnapshot()).toMatchObject({
				isConnecting: false,
				isUserCancelled: true,
				error: null,
			});
		});

		it("records the error when open fails", async () => {
			const port = new FakeSerialPort();
			port.failOpenWith = new DOMException("busy", "NetworkError");
			const { store } = setup(port);
			await store.connect({ options: { baudRate: 9600 } });
			expect(store.getSnapshot().isConnected).toBe(false);
			expect(store.getSnapshot().error?.message).toBe("busy");
		});

		it("normalizes non-Error rejections into a fallback Error", async () => {
			const { serial } = createFakeSerial(() => Promise.reject("boom"));
			const store = new SerialStore({ serial });
			await store.connect({ options: { baudRate: 9600 } });
			expect(store.getSnapshot().error).toBeInstanceOf(Error);
			expect(store.getSnapshot().error?.message).toBe("Failed to connect");
		});

		it("ignores connect while already connected", async () => {
			const { store, requestPort } = await connected();
			await store.connect({ options: { baudRate: 115200 } });
			expect(requestPort).toHaveBeenCalledTimes(1);
			expect(store.getSnapshot().error).toBeNull();
		});

		it("ignores a second connect while one is in progress", async () => {
			const port = new FakeSerialPort();
			const gate = deferred<SerialPort>();
			const { serial, requestPort } = createFakeSerial(() => gate.promise);
			const store = new SerialStore({ serial });
			const first = store.connect({ options: { baudRate: 9600 } });
			await store.connect({ options: { baudRate: 115200 } });
			gate.resolve(port.asSerialPort());
			await first;
			expect(requestPort).toHaveBeenCalledTimes(1);
			expect(port.openCalls).toEqual([{ baudRate: 9600 }]);
		});

		it("closes the port after open when disconnect was called while connecting", async () => {
			const port = new FakeSerialPort();
			const gate = deferred<SerialPort>();
			const { serial } = createFakeSerial(() => gate.promise);
			const store = new SerialStore({ serial });

			const connecting = store.connect({ options: { baudRate: 9600 } });
			expect(store.getSnapshot().isConnecting).toBe(true);
			await store.disconnect();
			expect(store.getSnapshot().isConnecting).toBe(false);

			gate.resolve(port.asSerialPort());
			await connecting;
			expect(port.openCalls).toHaveLength(1);
			expect(port.isOpen).toBe(false);
			expect(store.getSnapshot()).toMatchObject({
				port: null,
				isConnected: false,
				error: null,
			});
		});

		it("does not record an error when an aborted connect fails later", async () => {
			const gate = deferred<SerialPort>();
			const { serial } = createFakeSerial(() => gate.promise);
			const store = new SerialStore({ serial });
			const connecting = store.connect({ options: { baudRate: 9600 } });
			await store.disconnect();
			gate.reject(new Error("late failure"));
			await connecting;
			expect(store.getSnapshot().error).toBeNull();
		});
	});

	describe("disconnect", () => {
		it("closes the port and drops it from the state", async () => {
			const { store, port } = await connected();
			await store.disconnect();
			expect(port.isOpen).toBe(false);
			expect(store.getSnapshot()).toMatchObject({
				port: null,
				isConnected: false,
				error: null,
			});
		});

		it("does nothing when not connected", async () => {
			const { store, port } = setup();
			await store.disconnect();
			expect(port.closeCallCount).toBe(0);
		});

		it("releases the reader before close while subscribing", async () => {
			const { store, port } = await connected();
			store.startSubscribe();
			expect(port.readable?.locked).toBe(true);
			await store.disconnect();
			expect(port.isOpen).toBe(false);
			expect(store.getSnapshot()).toMatchObject({
				isConnected: false,
				isSubscribing: false,
				error: null,
			});
		});

		it("waits for queued writes before closing", async () => {
			const { store, port } = await connected();
			const first = store.write("a");
			const second = store.write("b");
			await store.disconnect();
			expect(await first).toBe(true);
			expect(await second).toBe(true);
			expect(decodeAll(port.written)).toEqual(["a", "b"]);
			expect(port.isOpen).toBe(false);
		});

		it("keeps the port with an error when close fails so it can be retried", async () => {
			const { store, port } = await connected();
			port.failCloseWith = new DOMException("failed", "NetworkError");
			await store.disconnect();
			expect(store.getSnapshot()).toMatchObject({
				port: port.asSerialPort(),
				isConnected: true,
				error: expect.objectContaining({ message: "failed" }),
			});

			port.failCloseWith = undefined;
			await store.disconnect();
			expect(store.getSnapshot()).toMatchObject({
				port: null,
				isConnected: false,
				error: null,
			});
		});

		it("normalizes a non-Error close failure into a fallback Error", async () => {
			const { store, port } = await connected();
			port.failCloseWith = "boom";
			await store.disconnect();
			expect(store.getSnapshot().error?.message).toBe("Failed to disconnect");
		});

		it("joins concurrent disconnect calls and closes once", async () => {
			const { store, port } = await connected();
			await Promise.all([store.disconnect(), store.disconnect()]);
			expect(port.closeCallCount).toBe(1);
			expect(store.getSnapshot().isConnected).toBe(false);
		});
	});

	describe("device removal", () => {
		it("resets the connection on the disconnect event", async () => {
			const { store, port } = await connected();
			port.simulateDeviceRemoval();
			expect(store.getSnapshot()).toMatchObject({
				port: null,
				isConnected: false,
				isSubscribing: false,
			});
		});

		it("ends the read loop on removal without recording the read failure", async () => {
			const { store, port } = await connected();
			store.startSubscribe();
			port.simulateDeviceRemoval();
			await flushMicrotasks();
			expect(store.getSnapshot()).toMatchObject({
				isConnected: false,
				isSubscribing: false,
				error: null,
			});
		});

		it("keeps a read error that preceded the disconnect event", async () => {
			const { store, port } = await connected();
			store.startSubscribe();
			port.failReadable(new DOMException("lost", "NetworkError"));
			await flushMicrotasks();
			expect(store.getSnapshot().error?.message).toBe("lost");

			port.dispatchEvent(new Event("disconnect"));
			expect(store.getSnapshot()).toMatchObject({
				isConnected: false,
				error: expect.objectContaining({ message: "lost" }),
			});
		});

		it("rejects writes after the device was removed", async () => {
			const { store, port } = await connected();
			port.simulateDeviceRemoval();
			expect(await store.write("x")).toBe(false);
			expect(store.getSnapshot().error?.message).toBe("Port is not writable");
		});

		it("can connect again after removal", async () => {
			const { store, port } = await connected();
			port.simulateDeviceRemoval();
			await store.connect({ options: { baudRate: 9600 } });
			expect(store.getSnapshot().isConnected).toBe(true);
		});

		it("ignores events from a port that disconnect() already closed", async () => {
			const first = new FakeSerialPort();
			const second = new FakeSerialPort();
			const ports = [first, second];
			const { serial } = createFakeSerial(() =>
				Promise.resolve((ports.shift() as FakeSerialPort).asSerialPort()),
			);
			const store = new SerialStore({ serial });
			await store.connect({ options: { baudRate: 9600 } });
			await store.disconnect();
			await store.connect({ options: { baudRate: 9600 } });

			const before = store.getSnapshot();
			first.dispatchEvent(new Event("disconnect"));
			expect(store.getSnapshot()).toBe(before);
			expect(before.port).toBe(second.asSerialPort());
		});

		it("does not report a close failure when the device was removed during close", async () => {
			const { store, port } = await connected();
			port.failCloseWith = new DOMException("gone", "NetworkError");
			const closing = store.disconnect();
			port.simulateDeviceRemoval();
			await closing;
			expect(store.getSnapshot()).toMatchObject({
				port: null,
				isConnected: false,
				error: null,
			});
		});
	});

	describe("write", () => {
		it("encodes strings as UTF-8 and resolves true", async () => {
			const { store, port } = await connected();
			expect(await store.write("héllo")).toBe(true);
			expect(decodeAll(port.written)).toEqual(["héllo"]);
		});

		it("writes a Uint8Array as-is and releases the writer lock", async () => {
			const { store, port } = await connected();
			await store.write(new Uint8Array([1, 2, 3]));
			expect(port.written).toEqual([new Uint8Array([1, 2, 3])]);
			expect(port.writable?.locked).toBe(false);
		});

		it("resolves false and records an error when not connected", async () => {
			const { store } = setup();
			expect(await store.write("x")).toBe(false);
			expect(store.getSnapshot().error?.message).toBe("Port is not writable");
		});

		it("serializes concurrent writes in call order", async () => {
			const { store, port } = await connected();
			const results = await Promise.all([
				store.write("1"),
				store.write("2"),
				store.write("3"),
			]);
			expect(results).toEqual([true, true, true]);
			expect(decodeAll(port.written)).toEqual(["1", "2", "3"]);
		});

		it("resolves false on failure and lets later writes proceed", async () => {
			const { store, port } = await connected();
			port.failWriteWith = new Error("write failed");
			expect(await store.write("a")).toBe(false);
			expect(store.getSnapshot().error?.message).toBe("write failed");
			expect(store.getSnapshot().isConnected).toBe(true);

			port.failWriteWith = undefined;
			expect(await store.write("b")).toBe(true);
			expect(decodeAll(port.written)).toEqual(["b"]);
		});

		it("normalizes a non-Error write failure into a fallback Error", async () => {
			const { store, port } = await connected();
			port.failWriteWith = "boom";
			expect(await store.write("a")).toBe(false);
			expect(store.getSnapshot().error?.message).toBe("Failed to write data");
		});
	});

	describe("startSubscribe and stopSubscribe", () => {
		it("decodes received chunks as text entries", async () => {
			const { store, port } = await connected();
			store.startSubscribe();
			expect(store.getSnapshot().isSubscribing).toBe(true);
			port.emit("hel");
			port.emit("lo");
			await vi.waitFor(() =>
				expect(receivedValues(store)).toEqual(["hel", "lo"]),
			);
			expect(store.getSnapshot().receivedData[0]).toMatchObject({
				mode: "text",
				timestamp: expect.any(Date),
			});
		});

		it("keeps an incomplete multi-byte sequence until the rest arrives", async () => {
			const { store, port } = await connected();
			store.startSubscribe();
			const bytes = new TextEncoder().encode("é");
			port.emit(bytes.slice(0, 1));
			port.emit(bytes.slice(1));
			await vi.waitFor(() => expect(receivedValues(store)).toEqual(["é"]));
		});

		it("flushes the decoder when the stream ends", async () => {
			const { store, port } = await connected();
			store.startSubscribe();
			port.emit(new TextEncoder().encode("é").slice(0, 1));
			port.endReadable();
			await vi.waitFor(() =>
				expect(store.getSnapshot().isSubscribing).toBe(false),
			);
			expect(receivedValues(store)).toEqual(["�"]);
			expect(store.getSnapshot().error).toBeNull();
		});

		it("copies binary chunks in binary mode", async () => {
			const { store, port } = await connected();
			store.startSubscribe({ mode: "binary" });
			const chunk = new Uint8Array([1, 2]);
			port.emit(chunk);
			await vi.waitFor(() => expect(receivedValues(store)).toEqual([[1, 2]]));
			const entry = store.getSnapshot().receivedData[0];
			expect(entry.mode).toBe("binary");
			expect(entry.value).not.toBe(chunk);
		});

		it("publishes chunks that arrive within one interval as a single update", async () => {
			const { serial } = createFakeSerial(() =>
				Promise.resolve(new FakeSerialPort().asSerialPort()),
			);
			const port = new FakeSerialPort();
			const { serial: serialWithPort } = createFakeSerial(() =>
				Promise.resolve(port.asSerialPort()),
			);
			void serial;
			const store = new SerialStore({
				serial: serialWithPort,
				flushIntervalMs: 20,
			});
			await store.connect({ options: { baudRate: 9600 } });
			store.startSubscribe();
			const listener = vi.fn();
			store.subscribe(listener);

			port.emit("a");
			port.emit("b");
			port.emit("c");
			await flushMicrotasks();
			expect(listener).not.toHaveBeenCalled();

			await vi.waitFor(() =>
				expect(receivedValues(store)).toEqual(["a", "b", "c"]),
			);
			expect(listener).toHaveBeenCalledTimes(1);
		});

		it("keeps only the last maxReceivedDataCount entries", async () => {
			const { store, port } = await connected();
			store.startSubscribe({ maxReceivedDataCount: 2 });
			port.emit("a");
			await vi.waitFor(() => expect(receivedValues(store)).toEqual(["a"]));
			port.emit("b");
			port.emit("c");
			await vi.waitFor(() => expect(receivedValues(store)).toEqual(["b", "c"]));
		});

		it("stopSubscribe releases the reader and keeps the connection", async () => {
			const { store, port } = await connected();
			store.startSubscribe();
			await store.stopSubscribe();
			expect(store.getSnapshot()).toMatchObject({
				isSubscribing: false,
				isConnected: true,
				error: null,
			});
			expect(port.readable?.locked).toBe(false);
		});

		it("stopSubscribe does nothing when not subscribing", async () => {
			const { store } = await connected();
			await expect(store.stopSubscribe()).resolves.toBeUndefined();
		});

		it("can subscribe again after stopping", async () => {
			const { store, port } = await connected();
			store.startSubscribe();
			await store.stopSubscribe();
			store.startSubscribe();
			port.emit("again");
			await vi.waitFor(() => expect(receivedValues(store)).toEqual(["again"]));
		});

		it("records an error and stops subscribing when read fails", async () => {
			const { store, port } = await connected();
			store.startSubscribe();
			port.failReadable(new Error("read failed"));
			await vi.waitFor(() =>
				expect(store.getSnapshot().isSubscribing).toBe(false),
			);
			expect(store.getSnapshot().error?.message).toBe("read failed");
			expect(store.getSnapshot().isConnected).toBe(true);
		});

		it("normalizes a non-Error read failure into a fallback Error", async () => {
			const { store, port } = await connected();
			store.startSubscribe();
			port.failReadable("boom");
			await vi.waitFor(() =>
				expect(store.getSnapshot().isSubscribing).toBe(false),
			);
			expect(store.getSnapshot().error?.message).toBe("Failed to read data");
		});

		it("records an error when not connected", () => {
			const { store } = setup();
			store.startSubscribe();
			expect(store.getSnapshot().error?.message).toBe(
				"Port is not connected or not readable",
			);
		});

		it("records the not-connected error while connecting (the port is still null)", () => {
			const gate = deferred<SerialPort>();
			const { serial } = createFakeSerial(() => gate.promise);
			const store = new SerialStore({ serial });
			void store.connect({ options: { baudRate: 9600 } });
			store.startSubscribe();
			expect(store.getSnapshot().error?.message).toBe(
				"Port is not connected or not readable",
			);
			expect(store.getSnapshot().isConnecting).toBe(true);
		});

		it("records an error when already subscribing", async () => {
			const { store, port } = await connected();
			store.startSubscribe();
			store.startSubscribe();
			expect(store.getSnapshot().error?.message).toBe("Already subscribing");
			expect(store.getSnapshot().isSubscribing).toBe(true);
			expect(port.readable?.locked).toBe(true);
		});

		it("records an error when getReader fails", async () => {
			const { store, port } = await connected();
			port.readable?.getReader();
			store.startSubscribe();
			expect(store.getSnapshot().isSubscribing).toBe(false);
			expect(store.getSnapshot().error).toBeInstanceOf(Error);
		});
	});

	describe("clearReceivedData", () => {
		it("clears published entries", async () => {
			const { store, port } = await connected();
			store.startSubscribe();
			port.emit("a");
			await vi.waitFor(() => expect(receivedValues(store)).toEqual(["a"]));
			store.clearReceivedData();
			expect(store.getSnapshot().receivedData).toEqual([]);
		});

		it("discards chunks that were received but not yet published", async () => {
			const port = new FakeSerialPort();
			const { serial } = createFakeSerial(() =>
				Promise.resolve(port.asSerialPort()),
			);
			const store = new SerialStore({ serial, flushIntervalMs: 20 });
			await store.connect({ options: { baudRate: 9600 } });
			store.startSubscribe();
			port.emit("stale");
			await flushMicrotasks();
			store.clearReceivedData();
			port.emit("fresh");
			await vi.waitFor(() => expect(receivedValues(store)).toEqual(["fresh"]));
		});

		it("does not notify when there is nothing to clear", async () => {
			const { store } = setup();
			const listener = vi.fn();
			store.subscribe(listener);
			store.clearReceivedData();
			expect(listener).not.toHaveBeenCalled();
		});
	});

	describe("dispose", () => {
		it("closes the port when connected", async () => {
			const { store, port } = await connected();
			await store.dispose();
			expect(port.isOpen).toBe(false);
			expect(store.getSnapshot().isConnected).toBe(false);
		});

		it("does nothing when idle and leaves the store usable", async () => {
			const { store } = setup();
			await store.dispose();
			await store.connect({ options: { baudRate: 9600 } });
			expect(store.getSnapshot().isConnected).toBe(true);
		});
	});
});
