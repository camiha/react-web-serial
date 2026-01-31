import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { DEFAULT_MAX_RECEIVED_DATA_COUNT } from "./constants";
import { SerialContext } from "./context";
import { initialState, serialReducer } from "./reducer";
import type {
	SerialPortInfo,
	SerialReceivedDataEntry,
	StartSubscribeOptions,
	UseSerialPortParams,
} from "./types";

export interface SerialProviderProps {
	children: React.ReactNode;
}

const textEncoder = new TextEncoder();

export const SerialProvider = ({ children }: SerialProviderProps) => {
	const isAvailableSerialApi = "serial" in navigator;
	const [state, dispatch] = useReducer(serialReducer, initialState);

	// NOTE: state.isConnecting drive UI re-renders.
	// connectingAbortControllerRef provides a synchronous guard against concurrent
	// connection attempts and enables aborting an in-progress connection.
	const connectingAbortControllerRef = useRef<AbortController | null>(null);
	const subscribeAbortControllerRef = useRef<AbortController | null>(null);
	const readerRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(
		null,
	);
	const readLoopDoneRef = useRef<Promise<void> | null>(null);
	const writeQueueRef = useRef<Promise<boolean>>(Promise.resolve(true));

	useEffect(() => {
		return () => {
			if (connectingAbortControllerRef.current) {
				connectingAbortControllerRef.current.abort();
				connectingAbortControllerRef.current = null;
			}

			if (subscribeAbortControllerRef.current) {
				subscribeAbortControllerRef.current.abort();
				subscribeAbortControllerRef.current = null;
			}

			if (readerRef.current) {
				readerRef.current.cancel().catch(() => {});
				readerRef.current = null;
			}

			state.port?.close().catch(() => {});
			readLoopDoneRef.current = null;
			writeQueueRef.current = Promise.resolve(true);
		};
	}, [state.port]);

	const connect = useCallback(
		async (params?: UseSerialPortParams) => {
			if (connectingAbortControllerRef.current || state.port) return;

			const options = params?.options;
			const requestOptions = params?.requestOptions;

			if (!options) {
				dispatch({
					type: "CONNECT_ERROR",
					error: new Error("SerialOptions are required: pass to connect()"),
				});
				return;
			}

			const abortController = new AbortController();
			connectingAbortControllerRef.current = abortController;
			dispatch({ type: "CONNECT_START" });

			try {
				const requestedPort =
					await navigator.serial.requestPort(requestOptions);
				await requestedPort.open(options);

				if (abortController.signal.aborted) {
					try {
						await requestedPort.close();
					} catch {
						// NOTE: close() may fail if the port is already closed or in an invalid state.
						// Since we are aborting the connection, we can safely ignore this error.
					}
					return;
				}

				dispatch({ type: "CONNECT_SUCCESS", port: requestedPort });
			} catch (err) {
				// NOTE: disconnect() already dispatched CONNECT_ABORT, so skip further dispatch
				if (abortController.signal.aborted) return;

				// NOTE: on user dismissed the port selection dialog without choosing a device, throw NotFoundError
				// see https://wicg.github.io/serial/#example-1
				const isUserCancelled =
					err instanceof DOMException && err.name === "NotFoundError";
				if (isUserCancelled) {
					dispatch({ type: "CONNECT_CANCEL" });
					return;
				}

				const error =
					err instanceof Error ? err : new Error("Failed to connect");
				dispatch({ type: "CONNECT_ERROR", error });
			} finally {
				connectingAbortControllerRef.current = null;
			}
		},
		[state.port],
	);

	const disconnect = useCallback(async () => {
		if (connectingAbortControllerRef.current) {
			connectingAbortControllerRef.current.abort();
			connectingAbortControllerRef.current = null;
			dispatch({ type: "CONNECT_ABORT" });
			return;
		}

		if (!state.port) return;

		try {
			if (subscribeAbortControllerRef.current) {
				subscribeAbortControllerRef.current.abort();
			}
			if (readerRef.current) {
				try {
					await readerRef.current.cancel();
				} catch {
					// NOTE: cancel() may fail if the reader is already closed.
					// We still need to wait for the read loop to finish below.
				}
			}
			if (readLoopDoneRef.current) {
				await readLoopDoneRef.current;
			}

			await state.port.close();
			dispatch({ type: "DISCONNECT_SUCCESS" });
		} catch (err) {
			const error =
				err instanceof Error ? err : new Error("Failed to disconnect");
			dispatch({ type: "DISCONNECT_ERROR", error });
		} finally {
			subscribeAbortControllerRef.current = null;
			readerRef.current = null;
			readLoopDoneRef.current = null;
			writeQueueRef.current = Promise.resolve(true);
		}
	}, [state.port]);

	const write = useCallback(
		(data: string | Uint8Array): Promise<boolean> => {
			if (!state.port || !state.port.writable) {
				dispatch({
					type: "WRITE_ERROR",
					error: new Error("Port is not writable"),
				});
				return Promise.resolve(false);
			}

			const result = writeQueueRef.current.then(async () => {
				if (!state.port || !state.port.writable) {
					dispatch({
						type: "WRITE_ERROR",
						error: new Error("Port is not writable"),
					});
					return false;
				}

				const writer = state.port.writable.getWriter();

				try {
					if (typeof data === "string") {
						await writer.write(textEncoder.encode(data));
					} else {
						await writer.write(data);
					}
					return true;
				} catch (err) {
					const error =
						err instanceof Error ? err : new Error("Failed to write data");
					dispatch({ type: "WRITE_ERROR", error });
					return false;
				} finally {
					writer.releaseLock();
				}
			});

			// NOTE: Always resolve writeQueueRef so the next queued write can proceed
			// even if the current write failed. The error is already dispatched above.
			writeQueueRef.current = result.then(
				() => true,
				() => true,
			);
			return result;
		},
		[state.port],
	);

	const startSubscribe = useCallback(
		(options?: StartSubscribeOptions): void => {
			const effectiveMaxCount =
				options?.maxReceivedDataCount ?? DEFAULT_MAX_RECEIVED_DATA_COUNT;
			const effectiveMode = options?.mode ?? "text";
			if (!state.port || !state.port.readable) {
				dispatch({
					type: "SUBSCRIBE_ERROR",
					error: new Error("Port is not connected or not readable"),
				});
				return;
			}

			// NOTE: prevent subscription during connecting
			if (connectingAbortControllerRef.current) {
				dispatch({
					type: "SUBSCRIBE_ERROR",
					error: new Error("Cannot subscribe while connecting"),
				});
				return;
			}

			// NOTE: prevent concurrent subscription
			if (subscribeAbortControllerRef.current) {
				dispatch({
					type: "SUBSCRIBE_ERROR",
					error: new Error("Already subscribing"),
				});
				return;
			}

			const subscribeAbortController = new AbortController();
			subscribeAbortControllerRef.current = subscribeAbortController;
			const signal = subscribeAbortController.signal;

			let reader: ReadableStreamDefaultReader<Uint8Array>;
			try {
				reader = state.port.readable.getReader();
			} catch (err) {
				subscribeAbortControllerRef.current = null;
				const error =
					err instanceof Error ? err : new Error("Failed to start subscribe");
				dispatch({ type: "SUBSCRIBE_ERROR", error });
				return;
			}

			readerRef.current = reader;
			dispatch({ type: "SUBSCRIBE_START" });

			const decoder = effectiveMode === "text" ? new TextDecoder() : null;

			readLoopDoneRef.current = (async () => {
				try {
					while (!signal.aborted) {
						const { value, done } = await reader.read();
						if (done) break;

						if (value !== undefined) {
							const entry: SerialReceivedDataEntry =
								decoder !== null
									? {
											mode: "text",
											timestamp: new Date(),
											value: decoder.decode(value, { stream: true }),
										}
									: {
											mode: "binary",
											timestamp: new Date(),
											// Note: prevent issues if the stream's internal buffer is reused (defensive copy)
											value: new Uint8Array(value),
										};
							dispatch({
								type: "RECEIVE_DATA",
								entry,
								maxReceivedDataCount: effectiveMaxCount,
							});
						}
					}
				} catch (err) {
					if (!signal.aborted) {
						const error =
							err instanceof Error ? err : new Error("Failed to read data");
						dispatch({ type: "SUBSCRIBE_ERROR", error });
					}
				} finally {
					if (decoder !== null) {
						const remaining = decoder.decode();
						if (remaining) {
							dispatch({
								type: "RECEIVE_DATA",
								entry: {
									mode: "text",
									timestamp: new Date(),
									value: remaining,
								},
								maxReceivedDataCount: effectiveMaxCount,
							});
						}
					}
					reader.releaseLock();
					subscribeAbortControllerRef.current = null;
					readerRef.current = null;
					readLoopDoneRef.current = null;
					dispatch({ type: "SUBSCRIBE_FINISH" });
				}
			})();
		},
		[state.port],
	);

	const clearReceivedData = useCallback(() => {
		dispatch({ type: "CLEAR_RECEIVED_DATA" });
	}, []);

	const stopSubscribe = useCallback(async () => {
		if (!subscribeAbortControllerRef.current) return;

		subscribeAbortControllerRef.current.abort();

		if (readerRef.current) {
			try {
				await readerRef.current.cancel();
			} catch {
				// NOTE: cancel() may fail if the reader is already closed.
			}
		}
		if (readLoopDoneRef.current) {
			await readLoopDoneRef.current;
		}
	}, []);

	const contextValue = useMemo(
		() => ({
			isAvailableSerialApi,
			port: state.port as SerialPortInfo | null,
			isConnecting: state.isConnecting,
			isConnected: state.isConnected,
			isUserCancelled: state.isUserCancelled,
			isSubscribing: state.isSubscribing,
			receivedData: state.receivedData,
			error: state.error,
			connect,
			disconnect,
			write,
			startSubscribe,
			stopSubscribe,
			clearReceivedData,
		}),
		[
			isAvailableSerialApi,
			state.port,
			state.isConnecting,
			state.isConnected,
			state.isUserCancelled,
			state.error,
			state.isSubscribing,
			state.receivedData,
			connect,
			disconnect,
			write,
			startSubscribe,
			stopSubscribe,
			clearReceivedData,
		],
	);

	return <SerialContext value={contextValue}>{children}</SerialContext>;
};
