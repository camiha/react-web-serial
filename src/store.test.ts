import { describe, expect, it, vi } from "vitest";
import { SerialError } from "./errors";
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
	const { serial, requestPort, getPorts } = createFakeSerial(() =>
		Promise.resolve(port.asSerialPort()),
	);
	// NOTE: flush immediately so data tests do not depend on the frame interval.
	const store = new SerialStore({ serial, flushIntervalMs: 0 });
	return { store, port, requestPort, getPorts };
};

const connected = async (port: FakeSerialPort = new FakeSerialPort()) => {
	const ctx = setup(port);
	expect(await ctx.store.connect({ options: { baudRate: 9600 } })).toBe(true);
	return ctx;
};

const receivedValues = (store: SerialStore) =>
	store
		.getSnapshot()
		.receivedData.map((entry) =>
			entry.mode === "binary" ? Array.from(entry.value) : entry.value,
		);

const expectSerialError = (
	error: Error | null,
	code: SerialError["code"],
): void => {
	expect(error).toBeInstanceOf(SerialError);
	expect((error as SerialError).code).toBe(code);
};

describe("SerialStore", () => {
	describe("snapshot and subscription", () => {
		it("starts idle with an empty history", () => {
			const { store } = setup();
			expect(store.getSnapshot()).toEqual({
				status: "idle",
				port: null,
				isReading: false,
				isUserCancelled: false,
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
			expect(listener).toHaveBeenCalledTimes(2); // connecting, connected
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
		it("requests a port, opens it and resolves true", async () => {
			const { store, port, requestPort } = setup();
			const statuses: string[] = [];
			store.subscribe(() => statuses.push(store.getSnapshot().status));

			const result = await store.connect({
				options: { baudRate: 9600 },
				requestOptions: { filters: [{ usbVendorId: 0x2341 }] },
			});

			expect(result).toBe(true);
			expect(requestPort).toHaveBeenCalledWith({
				filters: [{ usbVendorId: 0x2341 }],
			});
			expect(port.openCalls).toEqual([{ baudRate: 9600 }]);
			expect(statuses).toEqual(["connecting", "connected"]);
			expect(store.getSnapshot()).toMatchObject({
				status: "connected",
				port: port.asSerialPort(),
				error: null,
			});
		});

		it("resolves false with options-required when options are missing", async () => {
			const { store, requestPort } = setup();
			expect(await store.connect()).toBe(false);
			expect(requestPort).not.toHaveBeenCalled();
			expectSerialError(store.getSnapshot().error, "options-required");
		});

		it("resolves false with not-available when the Web Serial API is missing", async () => {
			const store = new SerialStore({ serial: null });
			expect(await store.connect({ options: { baudRate: 9600 } })).toBe(false);
			expectSerialError(store.getSnapshot().error, "not-available");
		});

		it("resolves false and sets isUserCancelled without an error when the chooser is dismissed", async () => {
			const { serial } = createFakeSerial(() =>
				Promise.reject(userCancelledError()),
			);
			const store = new SerialStore({ serial });
			expect(await store.connect({ options: { baudRate: 9600 } })).toBe(false);
			expect(store.getSnapshot()).toMatchObject({
				status: "idle",
				isUserCancelled: true,
				error: null,
			});
		});

		it("clears isUserCancelled on the next connect", async () => {
			let attempt = 0;
			const port = new FakeSerialPort();
			const { serial } = createFakeSerial(() =>
				attempt++ === 0
					? Promise.reject(userCancelledError())
					: Promise.resolve(port.asSerialPort()),
			);
			const store = new SerialStore({ serial });
			await store.connect({ options: { baudRate: 9600 } });
			await store.connect({ options: { baudRate: 9600 } });
			expect(store.getSnapshot()).toMatchObject({
				status: "connected",
				isUserCancelled: false,
			});
		});

		it("resolves false and records the error when open fails", async () => {
			const port = new FakeSerialPort();
			port.failOpenWith = new DOMException("busy", "NetworkError");
			const { store } = setup(port);
			expect(await store.connect({ options: { baudRate: 9600 } })).toBe(false);
			expect(store.getSnapshot().status).toBe("idle");
			expect(store.getSnapshot().error?.message).toBe("busy");
		});

		it("normalizes non-Error rejections into a fallback Error", async () => {
			const { serial } = createFakeSerial(() => Promise.reject("boom"));
			const store = new SerialStore({ serial });
			await store.connect({ options: { baudRate: 9600 } });
			expect(store.getSnapshot().error).toBeInstanceOf(Error);
			expect(store.getSnapshot().error?.message).toBe("Failed to connect");
		});

		it("records invalid-state instead of reconnecting while connected", async () => {
			const { store, requestPort } = await connected();
			expect(await store.connect({ options: { baudRate: 115200 } })).toBe(
				false,
			);
			expect(requestPort).toHaveBeenCalledTimes(1);
			expect(store.getSnapshot().status).toBe("connected");
			expectSerialError(store.getSnapshot().error, "invalid-state");
			expect(store.getSnapshot().error?.message).toBe(
				"Cannot connect while connected",
			);
		});

		it("joins an in-flight connect instead of failing", async () => {
			const port = new FakeSerialPort();
			const gate = deferred<SerialPort>();
			const { serial, requestPort } = createFakeSerial(() => gate.promise);
			const store = new SerialStore({ serial });

			const first = store.connect({ options: { baudRate: 9600 } });
			const second = store.connect({ options: { baudRate: 115200 } });
			expect(second).toBe(first);
			expect(store.getSnapshot().error).toBeNull();

			gate.resolve(port.asSerialPort());
			expect(await Promise.all([first, second])).toEqual([true, true]);
			expect(requestPort).toHaveBeenCalledTimes(1);
			expect(port.openCalls).toEqual([{ baudRate: 9600 }]);
		});

		it("clears an error recorded while connecting once the connection succeeds", async () => {
			const port = new FakeSerialPort();
			const gate = deferred<SerialPort>();
			const { serial } = createFakeSerial(() => gate.promise);
			const store = new SerialStore({ serial });

			const connecting = store.connect({ options: { baudRate: 9600 } });
			expect(store.startReading()).toBe(false);
			expectSerialError(store.getSnapshot().error, "not-connected");

			gate.resolve(port.asSerialPort());
			await connecting;
			expect(store.getSnapshot()).toMatchObject({
				status: "connected",
				error: null,
			});
		});

		it("opens a given port without calling requestPort", async () => {
			const port = new FakeSerialPort();
			const { store, requestPort } = setup(new FakeSerialPort());
			expect(
				await store.connect({
					port: port.asSerialPort(),
					options: { baudRate: 9600 },
				}),
			).toBe(true);
			expect(requestPort).not.toHaveBeenCalled();
			expect(port.openCalls).toEqual([{ baudRate: 9600 }]);
			expect(store.getSnapshot().port).toBe(port.asSerialPort());
		});

		it("can open a given port even without a Serial instance", async () => {
			const port = new FakeSerialPort();
			const store = new SerialStore({ serial: null });
			await store.connect({
				port: port.asSerialPort(),
				options: { baudRate: 9600 },
			});
			expect(store.getSnapshot().status).toBe("connected");
		});

		it("closes the port after open and resolves false when disconnect was called while connecting", async () => {
			const port = new FakeSerialPort();
			const gate = deferred<SerialPort>();
			const { serial } = createFakeSerial(() => gate.promise);
			const store = new SerialStore({ serial });

			const connecting = store.connect({ options: { baudRate: 9600 } });
			expect(store.getSnapshot().status).toBe("connecting");
			expect(await store.disconnect()).toBe(true);
			expect(store.getSnapshot().status).toBe("idle");

			gate.resolve(port.asSerialPort());
			expect(await connecting).toBe(false);
			expect(port.openCalls).toHaveLength(1);
			expect(port.isOpen).toBe(false);
			expect(store.getSnapshot()).toMatchObject({
				status: "idle",
				port: null,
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
		it("closes the port, resolves true and returns to idle", async () => {
			const { store, port } = await connected();
			const statuses: string[] = [];
			store.subscribe(() => statuses.push(store.getSnapshot().status));
			expect(await store.disconnect()).toBe(true);
			expect(statuses).toEqual(["disconnecting", "idle"]);
			expect(port.isOpen).toBe(false);
			expect(store.getSnapshot().port).toBeNull();
		});

		it("resolves true without calling close when not connected", async () => {
			const { store, port } = setup();
			expect(await store.disconnect()).toBe(true);
			expect(port.closeCallCount).toBe(0);
		});

		it("releases the reader before close while reading", async () => {
			const { store, port } = await connected();
			store.startReading();
			expect(port.readable?.locked).toBe(true);
			await store.disconnect();
			expect(port.isOpen).toBe(false);
			expect(store.getSnapshot()).toMatchObject({
				status: "idle",
				isReading: false,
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

		it("resolves false and stays connected when close fails so it can be retried", async () => {
			const { store, port } = await connected();
			port.failCloseWith = new DOMException("failed", "NetworkError");
			expect(await store.disconnect()).toBe(false);
			expect(store.getSnapshot()).toMatchObject({
				status: "connected",
				port: port.asSerialPort(),
				error: expect.objectContaining({ message: "failed" }),
			});

			port.failCloseWith = undefined;
			expect(await store.disconnect()).toBe(true);
			expect(store.getSnapshot()).toMatchObject({
				status: "idle",
				port: null,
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
			expect(
				await Promise.all([store.disconnect(), store.disconnect()]),
			).toEqual([true, true]);
			expect(port.closeCallCount).toBe(1);
		});

		it("rejects writes and connects while disconnecting", async () => {
			const { store, requestPort } = await connected();
			const closing = store.disconnect();
			expect(await store.write("late")).toBe(false);
			expect(await store.connect({ options: { baudRate: 9600 } })).toBe(false);
			expect(store.getSnapshot().error?.message).toBe(
				"Cannot connect while disconnecting",
			);
			expect(requestPort).toHaveBeenCalledTimes(1);
			await closing;
		});
	});

	describe("device removal", () => {
		it("returns to idle and drops the port on the disconnect event", async () => {
			const { store, port } = await connected();
			port.simulateDeviceRemoval();
			expect(store.getSnapshot()).toMatchObject({
				status: "idle",
				port: null,
				isReading: false,
			});
		});

		it("ends the read loop on removal without recording the read failure", async () => {
			const { store, port } = await connected();
			store.startReading();
			port.simulateDeviceRemoval();
			await flushMicrotasks();
			expect(store.getSnapshot()).toMatchObject({
				status: "idle",
				isReading: false,
				error: null,
			});
		});

		it("keeps a read error that preceded the disconnect event", async () => {
			const { store, port } = await connected();
			store.startReading();
			port.failReadable(new DOMException("lost", "NetworkError"));
			await flushMicrotasks();
			expect(store.getSnapshot().error?.message).toBe("lost");

			port.dispatchEvent(new Event("disconnect"));
			expect(store.getSnapshot()).toMatchObject({
				status: "idle",
				error: expect.objectContaining({ message: "lost" }),
			});
		});

		it("rejects writes after the device was removed", async () => {
			const { store, port } = await connected();
			port.simulateDeviceRemoval();
			expect(await store.write("x")).toBe(false);
			expectSerialError(store.getSnapshot().error, "not-writable");
		});

		it("can connect again after removal", async () => {
			const { store, port } = await connected();
			port.simulateDeviceRemoval();
			expect(await store.connect({ options: { baudRate: 9600 } })).toBe(true);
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

		it("resolves disconnect with true when the device was removed during close", async () => {
			const { store, port } = await connected();
			port.failCloseWith = new DOMException("gone", "NetworkError");
			const closing = store.disconnect();
			port.simulateDeviceRemoval();
			expect(await closing).toBe(true);
			expect(store.getSnapshot()).toMatchObject({
				status: "idle",
				port: null,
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

		it("resolves false with not-writable when not connected", async () => {
			const { store } = setup();
			expect(await store.write("x")).toBe(false);
			expectSerialError(store.getSnapshot().error, "not-writable");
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
			expect(store.getSnapshot().status).toBe("connected");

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

	describe("startReading and stopReading", () => {
		it("returns true and decodes received chunks as text entries", async () => {
			const { store, port } = await connected();
			expect(store.startReading()).toBe(true);
			expect(store.getSnapshot().isReading).toBe(true);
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
			store.startReading();
			const bytes = new TextEncoder().encode("é");
			port.emit(bytes.slice(0, 1));
			port.emit(bytes.slice(1));
			await vi.waitFor(() => expect(receivedValues(store)).toEqual(["é"]));
		});

		it("flushes the decoder when the stream ends", async () => {
			const { store, port } = await connected();
			store.startReading();
			port.emit(new TextEncoder().encode("é").slice(0, 1));
			port.endReadable();
			await vi.waitFor(() => expect(store.getSnapshot().isReading).toBe(false));
			expect(receivedValues(store)).toEqual(["�"]);
			expect(store.getSnapshot().error).toBeNull();
		});

		it("copies binary chunks in binary mode", async () => {
			const { store, port } = await connected();
			store.startReading({ mode: "binary" });
			const chunk = new Uint8Array([1, 2]);
			port.emit(chunk);
			await vi.waitFor(() => expect(receivedValues(store)).toEqual([[1, 2]]));
			const entry = store.getSnapshot().receivedData[0];
			expect(entry.mode).toBe("binary");
			expect(entry.value).not.toBe(chunk);
		});

		it("hands raw chunks to onChunk before decoding", async () => {
			const { store, port } = await connected();
			const chunks: Uint8Array[] = [];
			store.startReading({ onChunk: (chunk) => chunks.push(chunk) });
			port.emit("ab");
			await vi.waitFor(() => expect(chunks).toHaveLength(1));
			expect(decodeAll(chunks)).toEqual(["ab"]);
		});

		it("keeps reading when onChunk throws", async () => {
			const { store, port } = await connected();
			const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
			try {
				store.startReading({
					onChunk: () => {
						throw new Error("parser bug");
					},
				});
				port.emit("a");
				port.emit("b");
				await vi.waitFor(() =>
					expect(receivedValues(store)).toEqual(["a", "b"]),
				);
				expect(store.getSnapshot()).toMatchObject({
					isReading: true,
					error: null,
				});
			} finally {
				errorSpy.mockRestore();
			}
		});

		it("publishes chunks that arrive within one interval as a single update", async () => {
			const port = new FakeSerialPort();
			const { serial } = createFakeSerial(() =>
				Promise.resolve(port.asSerialPort()),
			);
			const store = new SerialStore({ serial, flushIntervalMs: 20 });
			await store.connect({ options: { baudRate: 9600 } });
			store.startReading();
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

		it("gives every entry a unique increasing id that survives trimming", async () => {
			const { store, port } = await connected();
			store.startReading({ maxReceivedDataCount: 2 });
			port.emit("a");
			await vi.waitFor(() => expect(receivedValues(store)).toEqual(["a"]));
			port.emit("b");
			port.emit("c");
			await vi.waitFor(() => expect(receivedValues(store)).toEqual(["b", "c"]));
			// NOTE: "a" (id 1) was trimmed away; the survivors keep their ids.
			const ids = store.getSnapshot().receivedData.map((entry) => entry.id);
			expect(ids).toEqual([2, 3]);
		});

		it("keeps only the last maxReceivedDataCount entries", async () => {
			const { store, port } = await connected();
			store.startReading({ maxReceivedDataCount: 2 });
			port.emit("a");
			await vi.waitFor(() => expect(receivedValues(store)).toEqual(["a"]));
			port.emit("b");
			port.emit("c");
			await vi.waitFor(() => expect(receivedValues(store)).toEqual(["b", "c"]));
		});

		it("stopReading releases the reader and keeps the connection", async () => {
			const { store, port } = await connected();
			store.startReading();
			await store.stopReading();
			expect(store.getSnapshot()).toMatchObject({
				status: "connected",
				isReading: false,
				error: null,
			});
			expect(port.readable?.locked).toBe(false);
		});

		it("stopReading does nothing when not reading", async () => {
			const { store } = await connected();
			await expect(store.stopReading()).resolves.toBeUndefined();
		});

		it("can start reading again after stopping", async () => {
			const { store, port } = await connected();
			store.startReading();
			await store.stopReading();
			expect(store.startReading()).toBe(true);
			port.emit("again");
			await vi.waitFor(() => expect(receivedValues(store)).toEqual(["again"]));
		});

		it("records an error and stops reading when read fails", async () => {
			const { store, port } = await connected();
			store.startReading();
			port.failReadable(new Error("read failed"));
			await vi.waitFor(() => expect(store.getSnapshot().isReading).toBe(false));
			expect(store.getSnapshot().error?.message).toBe("read failed");
			expect(store.getSnapshot().status).toBe("connected");
		});

		it("normalizes a non-Error read failure into a fallback Error", async () => {
			const { store, port } = await connected();
			store.startReading();
			port.failReadable("boom");
			await vi.waitFor(() => expect(store.getSnapshot().isReading).toBe(false));
			expect(store.getSnapshot().error?.message).toBe("Failed to read data");
		});

		it("returns false with not-connected when not connected", () => {
			const { store } = setup();
			expect(store.startReading()).toBe(false);
			expectSerialError(store.getSnapshot().error, "not-connected");
		});

		it("returns false with already-reading and keeps the running loop", async () => {
			const { store, port } = await connected();
			store.startReading();
			expect(store.startReading()).toBe(false);
			expectSerialError(store.getSnapshot().error, "already-reading");
			expect(store.getSnapshot().isReading).toBe(true);
			expect(port.readable?.locked).toBe(true);
		});

		it("returns false and records the error when getReader fails", async () => {
			const { store, port } = await connected();
			port.readable?.getReader();
			expect(store.startReading()).toBe(false);
			expect(store.getSnapshot().isReading).toBe(false);
			expect(store.getSnapshot().error).toBeInstanceOf(Error);
		});
	});

	describe("getPorts", () => {
		it("forwards to serial.getPorts()", async () => {
			const port = new FakeSerialPort();
			const { store, getPorts } = setup();
			getPorts.mockResolvedValue([port.asSerialPort()]);
			expect(await store.getPorts()).toEqual([port.asSerialPort()]);
		});

		it("resolves to an empty list without a Serial instance", async () => {
			const store = new SerialStore({ serial: null });
			expect(await store.getPorts()).toEqual([]);
		});
	});

	describe("clearError", () => {
		it("clears the error and notifies once", async () => {
			const { store } = setup();
			await store.write("x");
			expect(store.getSnapshot().error).not.toBeNull();
			const listener = vi.fn();
			store.subscribe(listener);
			store.clearError();
			expect(store.getSnapshot().error).toBeNull();
			expect(listener).toHaveBeenCalledTimes(1);
		});

		it("does not notify when there is no error", () => {
			const { store } = setup();
			const listener = vi.fn();
			store.subscribe(listener);
			store.clearError();
			expect(listener).not.toHaveBeenCalled();
		});
	});

	describe("clearReceivedData", () => {
		it("clears published entries", async () => {
			const { store, port } = await connected();
			store.startReading();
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
			store.startReading();
			port.emit("stale");
			await flushMicrotasks();
			store.clearReceivedData();
			port.emit("fresh");
			await vi.waitFor(() => expect(receivedValues(store)).toEqual(["fresh"]));
		});

		it("does not notify when there is nothing to clear", () => {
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
			expect(store.getSnapshot().status).toBe("idle");
		});

		it("does nothing when idle and leaves the store usable", async () => {
			const { store } = setup();
			await store.dispose();
			expect(await store.connect({ options: { baudRate: 9600 } })).toBe(true);
		});
	});
});
