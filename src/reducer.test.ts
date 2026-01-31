import { describe, expect, it } from "vitest";
import { initialState, serialReducer } from "./reducer";
import type { SerialReducerState } from "./types";

describe("serialReducer", () => {
	it("CONNECT_START: sets isConnecting to true and clears error and isUserCancelled", () => {
		const prev: SerialReducerState = {
			...initialState,
			error: new Error("old"),
			isUserCancelled: true,
		};
		const next = serialReducer(prev, { type: "CONNECT_START" });
		expect(next.isConnecting).toBe(true);
		expect(next.isUserCancelled).toBe(false);
		expect(next.error).toBeNull();
	});

	it("CONNECT_SUCCESS: sets port, isConnected to true, and clears connecting state", () => {
		const prev: SerialReducerState = {
			...initialState,
			isConnecting: true,
		};
		const mockPort = {} as SerialPort;
		const next = serialReducer(prev, {
			type: "CONNECT_SUCCESS",
			port: mockPort,
		});
		expect(next.port).toBe(mockPort);
		expect(next.isConnecting).toBe(false);
		expect(next.isConnected).toBe(true);
		expect(next.isUserCancelled).toBe(false);
		expect(next.error).toBeNull();
	});

	it("CONNECT_CANCEL: sets isConnecting to false and isUserCancelled to true", () => {
		const prev: SerialReducerState = {
			...initialState,
			isConnecting: true,
		};
		const next = serialReducer(prev, { type: "CONNECT_CANCEL" });
		expect(next.isConnecting).toBe(false);
		expect(next.isUserCancelled).toBe(true);
		expect(next.error).toBeNull();
	});

	it("CONNECT_CANCEL: clears previous error", () => {
		const prev: SerialReducerState = {
			...initialState,
			isConnecting: true,
			error: new Error("previous error"),
		};
		const next = serialReducer(prev, { type: "CONNECT_CANCEL" });
		expect(next.error).toBeNull();
	});

	it("CONNECT_ERROR: sets error and clears isConnecting", () => {
		const prev: SerialReducerState = {
			...initialState,
			isConnecting: true,
		};
		const error = new Error("connection failed");
		const next = serialReducer(prev, { type: "CONNECT_ERROR", error });
		expect(next.isConnecting).toBe(false);
		expect(next.error).toBe(error);
	});

	it("CONNECT_ABORT: resets port, connection, subscribing state, and clears error", () => {
		const prev: SerialReducerState = {
			...initialState,
			port: {} as SerialPort,
			isConnecting: true,
			isConnected: true,
			isUserCancelled: true,
			isSubscribing: true,
			error: new Error("previous error"),
		};
		const next = serialReducer(prev, { type: "CONNECT_ABORT" });
		expect(next.port).toBeNull();
		expect(next.isConnecting).toBe(false);
		expect(next.isConnected).toBe(false);
		expect(next.isUserCancelled).toBe(false);
		expect(next.isSubscribing).toBe(false);
		expect(next.error).toBeNull();
	});

	it("DISCONNECT_SUCCESS: clears port, isConnected, isSubscribing, and error", () => {
		const prev: SerialReducerState = {
			...initialState,
			port: {} as SerialPort,
			isConnected: true,
			isSubscribing: true,
			error: new Error("old"),
		};
		const next = serialReducer(prev, { type: "DISCONNECT_SUCCESS" });
		expect(next.port).toBeNull();
		expect(next.isConnected).toBe(false);
		expect(next.isSubscribing).toBe(false);
		expect(next.error).toBeNull();
	});

	it("DISCONNECT_ERROR: clears port and connection state, sets error", () => {
		const prev: SerialReducerState = {
			...initialState,
			port: {} as SerialPort,
			isConnected: true,
			isSubscribing: true,
		};
		const error = new Error("close failed");
		const next = serialReducer(prev, { type: "DISCONNECT_ERROR", error });
		expect(next.port).toBeNull();
		expect(next.isConnected).toBe(false);
		expect(next.isSubscribing).toBe(false);
		expect(next.error).toBe(error);
	});

	it("WRITE_ERROR: sets error without changing other state", () => {
		const prev: SerialReducerState = {
			...initialState,
			port: {} as SerialPort,
			isConnected: true,
		};
		const error = new Error("write failed");
		const next = serialReducer(prev, { type: "WRITE_ERROR", error });
		expect(next.error).toBe(error);
		expect(next.isConnected).toBe(true);
		expect(next.port).toBe(prev.port);
	});

	it("SUBSCRIBE_START: sets isSubscribing to true and clears error", () => {
		const prev: SerialReducerState = {
			...initialState,
			error: new Error("old"),
		};
		const next = serialReducer(prev, { type: "SUBSCRIBE_START" });
		expect(next.isSubscribing).toBe(true);
		expect(next.error).toBeNull();
	});

	it("SUBSCRIBE_FINISH: sets isSubscribing to false", () => {
		const prev: SerialReducerState = {
			...initialState,
			isSubscribing: true,
		};
		const next = serialReducer(prev, { type: "SUBSCRIBE_FINISH" });
		expect(next.isSubscribing).toBe(false);
	});

	it("SUBSCRIBE_ERROR: sets isSubscribing to false and sets error", () => {
		const prev: SerialReducerState = {
			...initialState,
			isSubscribing: true,
		};
		const error = new Error("Cannot subscribe while connecting");
		const next = serialReducer(prev, { type: "SUBSCRIBE_ERROR", error });
		expect(next.isSubscribing).toBe(false);
		expect(next.error).toBe(error);
	});

	describe("RECEIVE_DATA", () => {
		it("appends text entry to receivedData", () => {
			const entry = {
				mode: "text" as const,
				timestamp: new Date(),
				value: "hello",
			};
			const next = serialReducer(initialState, {
				type: "RECEIVE_DATA",
				entry,
				maxReceivedDataCount: 1000,
			});
			expect(next.receivedData).toEqual([entry]);
		});

		it("appends binary entry to receivedData", () => {
			const entry = {
				mode: "binary" as const,
				timestamp: new Date(),
				value: new Uint8Array([0x01, 0x02, 0x03]),
			};
			const next = serialReducer(initialState, {
				type: "RECEIVE_DATA",
				entry,
				maxReceivedDataCount: 1000,
			});
			expect(next.receivedData).toEqual([entry]);
		});

		it("trims text receivedData when exceeding maxReceivedDataCount", () => {
			const entries = [
				{ mode: "text" as const, timestamp: new Date(), value: "a" },
				{ mode: "text" as const, timestamp: new Date(), value: "b" },
			];
			const prev: SerialReducerState = {
				...initialState,
				receivedData: entries,
			};
			const newEntry = {
				mode: "text" as const,
				timestamp: new Date(),
				value: "c",
			};
			const next = serialReducer(prev, {
				type: "RECEIVE_DATA",
				entry: newEntry,
				maxReceivedDataCount: 2,
			});
			expect(next.receivedData).toEqual([entries[1], newEntry]);
		});

		it("trims binary receivedData when exceeding maxReceivedDataCount", () => {
			const entries = [
				{
					mode: "binary" as const,
					timestamp: new Date(),
					value: new Uint8Array([0x01]),
				},
				{
					mode: "binary" as const,
					timestamp: new Date(),
					value: new Uint8Array([0x02]),
				},
			];
			const prev: SerialReducerState = {
				...initialState,
				receivedData: entries,
			};
			const newEntry = {
				mode: "binary" as const,
				timestamp: new Date(),
				value: new Uint8Array([0x03]),
			};
			const next = serialReducer(prev, {
				type: "RECEIVE_DATA",
				entry: newEntry,
				maxReceivedDataCount: 2,
			});
			expect(next.receivedData).toEqual([entries[1], newEntry]);
		});

		it("does not trim when within maxReceivedDataCount", () => {
			const entry = {
				mode: "text" as const,
				timestamp: new Date(),
				value: "a",
			};
			const prev: SerialReducerState = {
				...initialState,
				receivedData: [entry],
			};
			const newEntry = {
				mode: "text" as const,
				timestamp: new Date(),
				value: "b",
			};
			const next = serialReducer(prev, {
				type: "RECEIVE_DATA",
				entry: newEntry,
				maxReceivedDataCount: 5,
			});
			expect(next.receivedData).toEqual([entry, newEntry]);
		});
	});

	it("CLEAR_RECEIVED_DATA: clears receivedData to empty array", () => {
		const prev: SerialReducerState = {
			...initialState,
			receivedData: [{ mode: "text", timestamp: new Date(), value: "data" }],
		};
		const next = serialReducer(prev, { type: "CLEAR_RECEIVED_DATA" });
		expect(next.receivedData).toEqual([]);
	});

	describe("unknown action", () => {
		it("throws for unexpected action type", () => {
			expect(() => {
				// @ts-expect-error -- testing unknown action
				serialReducer(initialState, { type: "UNKNOWN_ACTION" });
			}).toThrow("Unexpected action: UNKNOWN_ACTION");
		});
	});
});
