import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, useContext, useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SerialContext } from "./context";
import { useSerialPort } from "./hook";
import { SerialProvider } from "./provider";
import { FakeSerialPort } from "./test/fake-serial-port";

const MockConsumer = () => {
	const context = useContext(SerialContext);
	const [writeResult, setWriteResult] = useState<string>("");
	const [concurrentWriteResults, setConcurrentWriteResults] =
		useState<string>("");

	return (
		<div>
			<span data-testid="isAvailableSerialApi">
				{String(context?.isAvailableSerialApi)}
			</span>
			<span data-testid="isConnecting">{String(context?.isConnecting)}</span>
			<span data-testid="isConnected">{String(context?.isConnected)}</span>
			<span data-testid="isUserCancelled">
				{String(context?.isUserCancelled)}
			</span>
			<span data-testid="error">
				{context?.error ? context.error.message : "null"}
			</span>
			<span data-testid="port">{context?.port ? "exists" : "null"}</span>
			<span data-testid="isSubscribing">{String(context?.isSubscribing)}</span>
			<span data-testid="receivedData">
				{JSON.stringify(
					context?.receivedData.map((d) =>
						d.mode === "binary" ? Array.from(d.value) : d.value,
					) ?? [],
				)}
			</span>
			<span data-testid="writeResult">{writeResult}</span>
			<span data-testid="concurrentWriteResults">{concurrentWriteResults}</span>
			<button type="button" onClick={() => context?.connect()}>
				connect(without options)
			</button>
			<button
				type="button"
				onClick={() => context?.connect({ options: { baudRate: 9600 } })}
			>
				connect(with options)
			</button>
			<button
				type="button"
				onClick={() =>
					context?.connect({
						options: { baudRate: 9600 },
						requestOptions: { filters: [{ usbVendorId: 0x2341 }] },
					})
				}
			>
				connect(with requestOptions)
			</button>
			<button type="button" onClick={() => context?.disconnect()}>
				disconnect
			</button>
			<button
				type="button"
				onClick={async () => {
					const result = await context?.write("hello");
					setWriteResult(String(result));
				}}
			>
				write(string)
			</button>
			<button
				type="button"
				onClick={async () => {
					const result = await context?.write(new Uint8Array([0x01, 0x02]));
					setWriteResult(String(result));
				}}
			>
				write(binary)
			</button>
			<button
				type="button"
				onClick={() => {
					context?.startSubscribe();
				}}
			>
				startSubscribe
			</button>
			<button
				type="button"
				onClick={() => {
					context?.startSubscribe({ mode: "binary" });
				}}
			>
				startSubscribe(binary)
			</button>
			<button
				type="button"
				onClick={async () => {
					await context?.stopSubscribe();
				}}
			>
				stopSubscribe
			</button>
			<button type="button" onClick={() => context?.clearReceivedData()}>
				clearReceivedData
			</button>
			<button
				type="button"
				onClick={async () => {
					const results = await Promise.all([
						context?.write("first"),
						context?.write("second"),
						context?.write("third"),
					]);
					setConcurrentWriteResults(JSON.stringify(results));
				}}
			>
				concurrentWrite
			</button>
		</div>
	);
};

describe("SerialProvider", () => {
	const originalSerial = Object.getOwnPropertyDescriptor(navigator, "serial");

	// NOTE: the store registers a "disconnect" listener on the port, so the mock
	// needs the EventTarget methods even though these tests never fire it.
	const createMockPort = () => ({
		open: vi.fn().mockResolvedValue(undefined),
		close: vi.fn().mockResolvedValue(undefined),
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
		readable: null,
		writable: null,
	});

	const createMockReadable = (
		chunks: Uint8Array[],
		{ failOnRead }: { failOnRead?: Error } = {},
	) => {
		let index = 0;
		const mockReader = {
			read: vi.fn().mockImplementation(() => {
				if (failOnRead) {
					return Promise.reject(failOnRead);
				}
				if (index < chunks.length) {
					const value = chunks[index++];
					return Promise.resolve({ value, done: false });
				}
				return Promise.resolve({ value: undefined, done: true });
			}),
			cancel: vi.fn().mockResolvedValue(undefined),
			releaseLock: vi.fn(),
		};
		return {
			readable: { getReader: vi.fn().mockReturnValue(mockReader) },
			mockReader,
		};
	};

	const createBlockingReadable = () => {
		let rejectRead: (err: Error) => void;
		const mockReader = {
			read: vi.fn().mockImplementation(
				() =>
					new Promise((_resolve, reject) => {
						rejectRead = reject;
					}),
			),
			cancel: vi.fn().mockImplementation(() => {
				rejectRead(new Error("cancelled"));
				return Promise.resolve();
			}),
			releaseLock: vi.fn(),
		};
		const readable = { getReader: vi.fn().mockReturnValue(mockReader) };
		return { readable, mockReader };
	};

	const createMockWritable = () => {
		const mockWriter = {
			write: vi.fn().mockResolvedValue(undefined),
			releaseLock: vi.fn(),
		};
		return {
			writable: { getWriter: vi.fn().mockReturnValue(mockWriter) },
			mockWriter,
		};
	};

	const setupSerialMock = (mockPort: ReturnType<typeof createMockPort>) => {
		const requestPort = vi.fn().mockResolvedValue(mockPort);
		Object.defineProperty(navigator, "serial", {
			value: { requestPort },
			writable: true,
			configurable: true,
		});
		return { requestPort };
	};

	const renderAndConnect = async (
		mockPort: ReturnType<typeof createMockPort>,
	) => {
		setupSerialMock(mockPort);

		const result = render(
			<SerialProvider>
				<MockConsumer />
			</SerialProvider>,
		);

		await act(async () => {
			screen.getByText("connect(with options)").click();
		});

		await waitFor(() => {
			expect(screen.getByTestId("isConnected").textContent).toBe("true");
		});

		return result;
	};

	afterEach(() => {
		cleanup();
		if (originalSerial) {
			Object.defineProperty(navigator, "serial", originalSerial);
		} else {
			// @ts-expect-error -- delete property for cleanup
			delete navigator.serial;
		}
	});

	describe("isAvailableSerialApi", () => {
		beforeEach(() => {
			// @ts-expect-error -- delete property for testing
			delete navigator.serial;
		});

		it("returns true when navigator.serial exists", () => {
			Object.defineProperty(navigator, "serial", {
				value: {},
				writable: true,
				configurable: true,
			});

			render(
				<SerialProvider>
					<MockConsumer />
				</SerialProvider>,
			);

			expect(screen.getByTestId("isAvailableSerialApi").textContent).toBe(
				"true",
			);
		});

		it("returns false when navigator.serial does not exist", () => {
			render(
				<SerialProvider>
					<MockConsumer />
				</SerialProvider>,
			);

			expect(screen.getByTestId("isAvailableSerialApi").textContent).toBe(
				"false",
			);
		});
	});

	describe("connect", () => {
		it("connects successfully with valid options", async () => {
			const mockPort = createMockPort();
			setupSerialMock(mockPort);

			render(
				<SerialProvider>
					<MockConsumer />
				</SerialProvider>,
			);

			await act(async () => {
				screen.getByText("connect(with options)").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isConnected").textContent).toBe("true");
			});

			expect(navigator.serial.requestPort).toHaveBeenCalled();
			expect(mockPort.open).toHaveBeenCalledWith({ baudRate: 9600 });
			expect(screen.getByTestId("isConnecting").textContent).toBe("false");
			expect(screen.getByTestId("port").textContent).toBe("exists");
		});

		it("passes requestOptions to navigator.serial.requestPort", async () => {
			const mockPort = createMockPort();
			const { requestPort } = setupSerialMock(mockPort);

			render(
				<SerialProvider>
					<MockConsumer />
				</SerialProvider>,
			);

			await act(async () => {
				screen.getByText("connect(with requestOptions)").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isConnected").textContent).toBe("true");
			});

			expect(requestPort).toHaveBeenCalledWith({
				filters: [{ usbVendorId: 0x2341 }],
			});
		});

		it("sets error when connect is called without options", async () => {
			const mockPort = createMockPort();
			setupSerialMock(mockPort);

			render(
				<SerialProvider>
					<MockConsumer />
				</SerialProvider>,
			);

			await act(async () => {
				screen.getByText("connect(without options)").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("error").textContent).toBe(
					"SerialOptions are required: pass to connect()",
				);
			});

			expect(screen.getByTestId("isConnected").textContent).toBe("false");
			expect(screen.getByTestId("isConnecting").textContent).toBe("false");
		});

		it("sets isUserCancelled when user cancels port selection dialog", async () => {
			Object.defineProperty(navigator, "serial", {
				value: {
					requestPort: vi
						.fn()
						.mockRejectedValue(
							new DOMException("No port selected", "NotFoundError"),
						),
				},
				writable: true,
				configurable: true,
			});

			render(
				<SerialProvider>
					<MockConsumer />
				</SerialProvider>,
			);

			await act(async () => {
				screen.getByText("connect(with options)").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isUserCancelled").textContent).toBe("true");
			});

			expect(screen.getByTestId("isConnecting").textContent).toBe("false");
			expect(screen.getByTestId("isConnected").textContent).toBe("false");
		});

		it("sets error for non-DOMException errors during connect", async () => {
			Object.defineProperty(navigator, "serial", {
				value: {
					requestPort: vi.fn().mockRejectedValue(new Error("Network failure")),
				},
				writable: true,
				configurable: true,
			});

			render(
				<SerialProvider>
					<MockConsumer />
				</SerialProvider>,
			);

			await act(async () => {
				screen.getByText("connect(with options)").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("error").textContent).toBe("Network failure");
			});

			expect(screen.getByTestId("isConnected").textContent).toBe("false");
			expect(screen.getByTestId("isConnecting").textContent).toBe("false");
		});

		it("sets fallback error for non-Error thrown values during connect", async () => {
			Object.defineProperty(navigator, "serial", {
				value: {
					requestPort: vi.fn().mockRejectedValue("string error"),
				},
				writable: true,
				configurable: true,
			});

			render(
				<SerialProvider>
					<MockConsumer />
				</SerialProvider>,
			);

			await act(async () => {
				screen.getByText("connect(with options)").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("error").textContent).toBe(
					"Failed to connect",
				);
			});

			expect(screen.getByTestId("isConnected").textContent).toBe("false");
		});

		it("ignores connect call when already connected", async () => {
			const mockPort = createMockPort();
			const { requestPort } = setupSerialMock(mockPort);

			render(
				<SerialProvider>
					<MockConsumer />
				</SerialProvider>,
			);

			await act(async () => {
				screen.getByText("connect(with options)").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isConnected").textContent).toBe("true");
			});

			requestPort.mockClear();
			mockPort.open.mockClear();

			await act(async () => {
				screen.getByText("connect(with options)").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isConnected").textContent).toBe("true");
			});

			expect(requestPort).not.toHaveBeenCalled();
			expect(mockPort.open).not.toHaveBeenCalled();
		});

		it("ignores second connect call while connecting is in progress", async () => {
			const mockPort = createMockPort();

			let resolveRequestPort: (port: typeof mockPort) => void;
			const requestPortPromise = new Promise<typeof mockPort>((resolve) => {
				resolveRequestPort = resolve;
			});

			const requestPort = vi.fn().mockReturnValue(requestPortPromise);
			Object.defineProperty(navigator, "serial", {
				value: { requestPort },
				writable: true,
				configurable: true,
			});

			render(
				<SerialProvider>
					<MockConsumer />
				</SerialProvider>,
			);

			await act(async () => {
				screen.getByText("connect(with options)").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isConnecting").textContent).toBe("true");
			});

			// second connect call while first is in progress
			await act(async () => {
				screen.getByText("connect(with options)").click();
			});

			// requestPort should only have been called once
			expect(requestPort).toHaveBeenCalledTimes(1);

			// resolve the pending request to complete the test cleanly
			await act(async () => {
				resolveRequestPort(mockPort);
			});

			await waitFor(() => {
				expect(screen.getByTestId("isConnected").textContent).toBe("true");
			});
		});
	});

	describe("disconnect", () => {
		it("disconnects successfully after connection", async () => {
			const mockPort = createMockPort();
			await renderAndConnect(mockPort);

			await act(async () => {
				screen.getByText("disconnect").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isConnected").textContent).toBe("false");
			});

			expect(mockPort.close).toHaveBeenCalled();
			expect(screen.getByTestId("port").textContent).toBe("null");
		});

		it("skips disconnect when not connected", async () => {
			const mockPort = createMockPort();
			setupSerialMock(mockPort);

			render(
				<SerialProvider>
					<MockConsumer />
				</SerialProvider>,
			);

			// disconnect without prior connect
			await act(async () => {
				screen.getByText("disconnect").click();
			});

			expect(screen.getByTestId("isConnected").textContent).toBe("false");
			expect(mockPort.close).not.toHaveBeenCalled();
		});

		it("sets error and keeps the port on disconnect failure so it can be retried", async () => {
			const mockPort = createMockPort();
			mockPort.close.mockRejectedValueOnce(new Error("Close failed"));
			await renderAndConnect(mockPort);

			await act(async () => {
				screen.getByText("disconnect").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("error").textContent).toBe("Close failed");
			});

			// NOTE: close() failed, so the port is still open and stays in the state
			expect(screen.getByTestId("isConnected").textContent).toBe("true");
			expect(screen.getByTestId("port").textContent).toBe("exists");

			await act(async () => {
				screen.getByText("disconnect").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isConnected").textContent).toBe("false");
			});
			expect(screen.getByTestId("port").textContent).toBe("null");
			expect(screen.getByTestId("error").textContent).toBe("null");
		});

		it("sets fallback error for non-Error thrown values during disconnect", async () => {
			const mockPort = createMockPort();
			mockPort.close.mockRejectedValue("string error");
			await renderAndConnect(mockPort);

			await act(async () => {
				screen.getByText("disconnect").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("error").textContent).toBe(
					"Failed to disconnect",
				);
			});

			expect(screen.getByTestId("isConnected").textContent).toBe("true");
			expect(screen.getByTestId("port").textContent).toBe("exists");
		});

		it("cancels connection when disconnect is called during connect", async () => {
			const mockPort = createMockPort();

			// delay requestPort to allow calling disconnect during connect
			let resolveRequestPort: (port: typeof mockPort) => void;
			const requestPortPromise = new Promise<typeof mockPort>((resolve) => {
				resolveRequestPort = resolve;
			});

			Object.defineProperty(navigator, "serial", {
				value: {
					requestPort: vi.fn().mockReturnValue(requestPortPromise),
				},
				writable: true,
				configurable: true,
			});

			render(
				<SerialProvider>
					<MockConsumer />
				</SerialProvider>,
			);

			await act(async () => {
				screen.getByText("connect(with options)").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isConnecting").textContent).toBe("true");
			});

			await act(async () => {
				screen.getByText("disconnect").click();
			});

			// isConnecting should be false immediately after CONNECT_ABORT
			expect(screen.getByTestId("isConnecting").textContent).toBe("false");
			expect(screen.getByTestId("isConnected").textContent).toBe("false");

			await act(async () => {
				resolveRequestPort?.(mockPort);
			});

			await waitFor(() => {
				expect(screen.getByTestId("isConnected").textContent).toBe("false");
			});

			expect(mockPort.close).toHaveBeenCalled();
			expect(screen.getByTestId("isUserCancelled").textContent).toBe("false");
		});
	});

	describe("write", () => {
		it("writes string data successfully", async () => {
			const mockPort = createMockPort();
			const { writable, mockWriter } = createMockWritable();
			await renderAndConnect(mockPort);

			// Attach writable to the mock port after connection
			Object.defineProperty(mockPort, "writable", { value: writable });

			await act(async () => {
				screen.getByText("write(string)").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("writeResult").textContent).toBe("true");
			});

			expect(mockWriter.write).toHaveBeenCalledWith(
				new TextEncoder().encode("hello"),
			);
			expect(mockWriter.releaseLock).toHaveBeenCalled();
		});

		it("writes Uint8Array data successfully", async () => {
			const mockPort = createMockPort();
			const { writable, mockWriter } = createMockWritable();
			await renderAndConnect(mockPort);

			Object.defineProperty(mockPort, "writable", { value: writable });

			await act(async () => {
				screen.getByText("write(binary)").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("writeResult").textContent).toBe("true");
			});

			expect(mockWriter.write).toHaveBeenCalledWith(
				new Uint8Array([0x01, 0x02]),
			);
			expect(mockWriter.releaseLock).toHaveBeenCalled();
		});

		it.each([
			{
				scenario: "port is null (not connected)",
				setup: async (mockPort: ReturnType<typeof createMockPort>) => {
					setupSerialMock(mockPort);
					render(
						<SerialProvider>
							<MockConsumer />
						</SerialProvider>,
					);
				},
			},
			{
				scenario: "port.writable is null",
				setup: async (mockPort: ReturnType<typeof createMockPort>) => {
					await renderAndConnect(mockPort);
					// writable remains null (default from createMockPort)
				},
			},
		])("returns false and sets error when $scenario", async ({ setup }) => {
			const mockPort = createMockPort();
			await setup(mockPort);

			await act(async () => {
				screen.getByText("write(string)").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("writeResult").textContent).toBe("false");
			});

			expect(screen.getByTestId("error").textContent).toBe(
				"Port is not writable",
			);
		});

		it("sets error state when write fails", async () => {
			const mockPort = createMockPort();
			const { writable, mockWriter } = createMockWritable();
			mockWriter.write.mockRejectedValue(new Error("Write failed"));
			await renderAndConnect(mockPort);

			Object.defineProperty(mockPort, "writable", { value: writable });

			await act(async () => {
				screen.getByText("write(string)").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("writeResult").textContent).toBe("false");
			});

			expect(screen.getByTestId("error").textContent).toBe("Write failed");
			expect(mockWriter.releaseLock).toHaveBeenCalled();
		});

		it("completes all concurrent write calls successfully", async () => {
			const mockPort = createMockPort();
			const { writable, mockWriter } = createMockWritable();
			await renderAndConnect(mockPort);

			Object.defineProperty(mockPort, "writable", { value: writable });

			await act(async () => {
				screen.getByText("concurrentWrite").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("concurrentWriteResults").textContent).toBe(
					JSON.stringify([true, true, true]),
				);
			});

			expect(mockWriter.write).toHaveBeenCalledTimes(3);
			expect(mockWriter.releaseLock).toHaveBeenCalledTimes(3);
			expect(screen.getByTestId("error").textContent).toBe("null");
		});

		it("serializes concurrent writes in order", async () => {
			const mockPort = createMockPort();
			const writeOrder: string[] = [];
			const mockWriter = {
				write: vi.fn().mockImplementation(async (data: Uint8Array) => {
					const text = new TextDecoder().decode(data);
					writeOrder.push(text);
				}),
				releaseLock: vi.fn(),
			};
			const writable = { getWriter: vi.fn().mockReturnValue(mockWriter) };
			await renderAndConnect(mockPort);

			Object.defineProperty(mockPort, "writable", { value: writable });

			await act(async () => {
				screen.getByText("concurrentWrite").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("concurrentWriteResults").textContent).toBe(
					JSON.stringify([true, true, true]),
				);
			});

			expect(writeOrder).toEqual(["first", "second", "third"]);
		});

		it("sets fallback error message for non-Error thrown values", async () => {
			const mockPort = createMockPort();
			const { writable, mockWriter } = createMockWritable();
			mockWriter.write.mockRejectedValue("some string error");
			await renderAndConnect(mockPort);

			Object.defineProperty(mockPort, "writable", { value: writable });

			await act(async () => {
				screen.getByText("write(string)").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("writeResult").textContent).toBe("false");
			});

			expect(screen.getByTestId("error").textContent).toBe(
				"Failed to write data",
			);
			expect(mockWriter.releaseLock).toHaveBeenCalled();
		});
	});

	describe("subscribe", () => {
		it("receives data via startSubscribe", async () => {
			const mockPort = createMockPort();
			const encoder = new TextEncoder();
			const { readable } = createMockReadable([
				encoder.encode("hello"),
				encoder.encode("world"),
			]);
			await renderAndConnect(mockPort);

			Object.defineProperty(mockPort, "readable", { value: readable });

			await act(async () => {
				screen.getByText("startSubscribe").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("receivedData").textContent).toBe(
					JSON.stringify(["hello", "world"]),
				);
			});

			expect(screen.getByTestId("isSubscribing").textContent).toBe("false");
		});

		it("stops subscription via stopSubscribe", async () => {
			const mockPort = createMockPort();
			const { readable } = createBlockingReadable();
			await renderAndConnect(mockPort);

			Object.defineProperty(mockPort, "readable", { value: readable });

			await act(async () => {
				screen.getByText("startSubscribe").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isSubscribing").textContent).toBe("true");
			});

			await act(async () => {
				screen.getByText("stopSubscribe").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isSubscribing").textContent).toBe("false");
			});
		});

		it.each([
			{
				scenario: "port is null (not connected)",
				setup: async (mockPort: ReturnType<typeof createMockPort>) => {
					setupSerialMock(mockPort);
					render(
						<SerialProvider>
							<MockConsumer />
						</SerialProvider>,
					);
				},
			},
			{
				scenario: "port.readable is null",
				setup: async (mockPort: ReturnType<typeof createMockPort>) => {
					await renderAndConnect(mockPort);
					// readable remains null (default from createMockPort)
				},
			},
		])("sets error and does not subscribe when $scenario", async ({
			setup,
		}) => {
			const mockPort = createMockPort();
			await setup(mockPort);

			await act(async () => {
				screen.getByText("startSubscribe").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("error").textContent).toBe(
					"Port is not connected or not readable",
				);
			});
			expect(screen.getByTestId("isSubscribing").textContent).toBe("false");
		});

		it("sets error when getReader() fails", async () => {
			const mockPort = createMockPort();
			const readable = {
				getReader: vi.fn().mockImplementation(() => {
					throw new Error("Reader lock failed");
				}),
			};
			await renderAndConnect(mockPort);

			Object.defineProperty(mockPort, "readable", { value: readable });

			await act(async () => {
				screen.getByText("startSubscribe").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("error").textContent).toBe(
					"Reader lock failed",
				);
			});

			expect(screen.getByTestId("isSubscribing").textContent).toBe("false");
		});

		it("sets error when reader.read() rejects", async () => {
			const mockPort = createMockPort();
			const { readable } = createMockReadable([], {
				failOnRead: new Error("Read error"),
			});
			await renderAndConnect(mockPort);

			Object.defineProperty(mockPort, "readable", { value: readable });

			await act(async () => {
				screen.getByText("startSubscribe").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("error").textContent).toBe("Read error");
			});

			expect(screen.getByTestId("isSubscribing").textContent).toBe("false");
		});

		it("sets fallback error for non-Error thrown values during read loop", async () => {
			const mockPort = createMockPort();
			let index = 0;
			const mockReader = {
				read: vi.fn().mockImplementation(() => {
					if (index++ === 0) {
						return Promise.reject("string error");
					}
					return Promise.resolve({ value: undefined, done: true });
				}),
				cancel: vi.fn().mockResolvedValue(undefined),
				releaseLock: vi.fn(),
			};
			const readable = { getReader: vi.fn().mockReturnValue(mockReader) };
			await renderAndConnect(mockPort);

			Object.defineProperty(mockPort, "readable", { value: readable });

			await act(async () => {
				screen.getByText("startSubscribe").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("error").textContent).toBe(
					"Failed to read data",
				);
			});

			expect(screen.getByTestId("isSubscribing").textContent).toBe("false");
		});

		it("stops subscription when disconnect is called during subscribe", async () => {
			const mockPort = createMockPort();
			const { readable } = createBlockingReadable();
			await renderAndConnect(mockPort);

			Object.defineProperty(mockPort, "readable", { value: readable });

			await act(async () => {
				screen.getByText("startSubscribe").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isSubscribing").textContent).toBe("true");
			});

			await act(async () => {
				screen.getByText("disconnect").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isConnected").textContent).toBe("false");
			});

			expect(screen.getByTestId("isSubscribing").textContent).toBe("false");
		});

		it("sets error when startSubscribe is called while already subscribing", async () => {
			const mockPort = createMockPort();
			const { readable } = createBlockingReadable();
			await renderAndConnect(mockPort);

			Object.defineProperty(mockPort, "readable", { value: readable });

			await act(async () => {
				screen.getByText("startSubscribe").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isSubscribing").textContent).toBe("true");
			});

			// second call while already subscribing
			await act(async () => {
				screen.getByText("startSubscribe").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("error").textContent).toBe(
					"Already subscribing",
				);
			});

			// cleanup
			await act(async () => {
				screen.getByText("stopSubscribe").click();
			});
		});

		it("sets error when startSubscribe is called while port is null during connecting", async () => {
			const mockPort = createMockPort();

			let resolveRequestPort: (port: typeof mockPort) => void;
			const requestPortPromise = new Promise<typeof mockPort>((resolve) => {
				resolveRequestPort = resolve;
			});

			Object.defineProperty(navigator, "serial", {
				value: {
					requestPort: vi.fn().mockReturnValue(requestPortPromise),
				},
				writable: true,
				configurable: true,
			});

			render(
				<SerialProvider>
					<MockConsumer />
				</SerialProvider>,
			);

			await act(async () => {
				screen.getByText("connect(with options)").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isConnecting").textContent).toBe("true");
			});

			// port is still null at this point, so startSubscribe hits the !port guard
			await act(async () => {
				screen.getByText("startSubscribe").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("error").textContent).toBe(
					"Port is not connected or not readable",
				);
			});

			expect(screen.getByTestId("isSubscribing").textContent).toBe("false");

			// resolve to avoid dangling promise
			await act(async () => {
				resolveRequestPort(mockPort);
			});
		});

		it("flushes remaining TextDecoder buffer on read loop end", async () => {
			const mockPort = createMockPort();
			// Simulate a multi-byte UTF-8 character split across chunks
			// "あ" = 0xE3 0x81 0x82 in UTF-8
			const chunk1 = new Uint8Array([0xe3, 0x81]); // incomplete "あ"
			const chunk2 = new Uint8Array([0x82]); // remaining byte of "あ"

			let readIndex = 0;
			const chunks = [chunk1, chunk2];
			const mockReader = {
				read: vi.fn().mockImplementation(() => {
					if (readIndex < chunks.length) {
						const value = chunks[readIndex++];
						return Promise.resolve({ value, done: false });
					}
					return Promise.resolve({ value: undefined, done: true });
				}),
				cancel: vi.fn().mockResolvedValue(undefined),
				releaseLock: vi.fn(),
			};
			const readable = { getReader: vi.fn().mockReturnValue(mockReader) };
			await renderAndConnect(mockPort);

			Object.defineProperty(mockPort, "readable", { value: readable });

			await act(async () => {
				screen.getByText("startSubscribe").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isSubscribing").textContent).toBe("false");
			});

			// The TextDecoder with stream:true on chunk1 will buffer the incomplete char,
			// chunk2 completes it, and the final flush ensures nothing is lost.
			// Combined result should contain "あ"
			await waitFor(() => {
				const data = screen.getByTestId("receivedData").textContent;
				expect(data).toContain("あ");
			});
		});

		it("receives binary data via startSubscribe with binary mode", async () => {
			const mockPort = createMockPort();
			const { readable } = createMockReadable([
				new Uint8Array([0x01, 0x02]),
				new Uint8Array([0x03, 0x04]),
			]);
			await renderAndConnect(mockPort);

			Object.defineProperty(mockPort, "readable", { value: readable });

			await act(async () => {
				screen.getByText("startSubscribe(binary)").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("receivedData").textContent).toBe(
					JSON.stringify([
						[1, 2],
						[3, 4],
					]),
				);
			});

			expect(screen.getByTestId("isSubscribing").textContent).toBe("false");
		});

		it("does not flush TextDecoder in binary mode", async () => {
			const mockPort = createMockPort();
			// In binary mode, incomplete UTF-8 bytes should be passed through as-is
			const chunk = new Uint8Array([0xe3, 0x81]); // incomplete UTF-8

			const mockReader = {
				read: vi
					.fn()
					.mockResolvedValueOnce({ value: chunk, done: false })
					.mockResolvedValueOnce({ value: undefined, done: true }),
				cancel: vi.fn().mockResolvedValue(undefined),
				releaseLock: vi.fn(),
			};
			const readable = { getReader: vi.fn().mockReturnValue(mockReader) };
			await renderAndConnect(mockPort);

			Object.defineProperty(mockPort, "readable", { value: readable });

			await act(async () => {
				screen.getByText("startSubscribe(binary)").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isSubscribing").textContent).toBe("false");
			});

			// Should have exactly one entry with the raw bytes, no flush entry
			await waitFor(() => {
				expect(screen.getByTestId("receivedData").textContent).toBe(
					JSON.stringify([[0xe3, 0x81]]),
				);
			});
		});

		it("skips stopSubscribe when no active subscription exists", async () => {
			const mockPort = createMockPort();
			await renderAndConnect(mockPort);

			// stopSubscribe without prior startSubscribe should not throw
			await act(async () => {
				screen.getByText("stopSubscribe").click();
			});

			expect(screen.getByTestId("isSubscribing").textContent).toBe("false");
			expect(screen.getByTestId("error").textContent).toBe("null");
		});
	});

	describe("clearReceivedData", () => {
		it("clears received data via clearReceivedData", async () => {
			const mockPort = createMockPort();
			const encoder = new TextEncoder();
			const { readable } = createMockReadable([
				encoder.encode("hello"),
				encoder.encode("world"),
			]);
			await renderAndConnect(mockPort);

			Object.defineProperty(mockPort, "readable", { value: readable });

			await act(async () => {
				screen.getByText("startSubscribe").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("receivedData").textContent).toBe(
					JSON.stringify(["hello", "world"]),
				);
			});

			await act(async () => {
				screen.getByText("clearReceivedData").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("receivedData").textContent).toBe(
					JSON.stringify([]),
				);
			});
		});
	});

	describe("unmount cleanup", () => {
		it("calls disconnect on unmount", async () => {
			const mockPort = createMockPort();
			const { unmount } = await renderAndConnect(mockPort);

			await act(async () => {
				unmount();
			});

			expect(mockPort.close).toHaveBeenCalled();
		});
	});

	describe("useSerialPort", () => {
		it("throws when used outside SerialProvider", () => {
			const BareHookConsumer = () => {
				useSerialPort({ options: { baudRate: 9600 } });
				return <div>should not render</div>;
			};

			expect(() => {
				render(<BareHookConsumer />);
			}).toThrow("useSerialPort must be used within a SerialProvider");
		});
	});

	describe("hook maxReceivedDataCount", () => {
		const HookConsumer = ({
			maxReceivedDataCount,
		}: {
			maxReceivedDataCount?: number;
		}) => {
			const {
				isConnected,
				isSubscribing,
				receivedData,
				connect,
				startSubscribe,
			} = useSerialPort({
				options: { baudRate: 9600 },
				maxReceivedDataCount,
			});

			return (
				<div>
					<span data-testid="isConnected">{String(isConnected)}</span>
					<span data-testid="isSubscribing">{String(isSubscribing)}</span>
					<span data-testid="receivedData">
						{JSON.stringify(
							receivedData.map((d) =>
								d.mode === "binary" ? Array.from(d.value) : d.value,
							),
						)}
					</span>
					<button type="button" onClick={connect}>
						connect
					</button>
					<button type="button" onClick={() => startSubscribe()}>
						startSubscribe
					</button>
				</div>
			);
		};

		it("trims to the value specified in hook params", async () => {
			const mockPort = createMockPort();
			const encoder = new TextEncoder();
			const { readable } = createMockReadable([
				encoder.encode("a"),
				encoder.encode("b"),
				encoder.encode("c"),
				encoder.encode("d"),
			]);

			setupSerialMock(mockPort);

			render(
				<SerialProvider>
					<HookConsumer maxReceivedDataCount={2} />
				</SerialProvider>,
			);

			await act(async () => {
				screen.getByText("connect").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isConnected").textContent).toBe("true");
			});

			Object.defineProperty(mockPort, "readable", { value: readable });

			await act(async () => {
				screen.getByText("startSubscribe").click();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isSubscribing").textContent).toBe("false");
			});

			// maxReceivedDataCount=2, so only last 2 entries remain
			await waitFor(() => {
				expect(screen.getByTestId("receivedData").textContent).toBe(
					JSON.stringify(["c", "d"]),
				);
			});
		});
	});

	describe("state that changes outside React", () => {
		// NOTE: a SerialPort built on real Web Streams, so that the "disconnect"
		// event and stream locks behave as in the browser.
		const setupFakePort = () => {
			const port = new FakeSerialPort();
			Object.defineProperty(navigator, "serial", {
				value: { requestPort: vi.fn().mockResolvedValue(port.asSerialPort()) },
				writable: true,
				configurable: true,
			});
			return port;
		};

		it("receives data under StrictMode", async () => {
			const port = setupFakePort();
			render(
				<StrictMode>
					<SerialProvider>
						<MockConsumer />
					</SerialProvider>
				</StrictMode>,
			);

			await act(async () => {
				screen.getByText("connect(with options)").click();
			});
			await waitFor(() => {
				expect(screen.getByTestId("isConnected").textContent).toBe("true");
			});

			await act(async () => {
				screen.getByText("startSubscribe").click();
			});
			await act(async () => {
				port.emit("hello");
			});

			await waitFor(() => {
				expect(screen.getByTestId("receivedData").textContent).toBe(
					JSON.stringify(["hello"]),
				);
			});
			expect(port.openCalls).toHaveLength(1);
		});

		it("reflects the device being removed while subscribing", async () => {
			const port = setupFakePort();
			render(
				<SerialProvider>
					<MockConsumer />
				</SerialProvider>,
			);

			await act(async () => {
				screen.getByText("connect(with options)").click();
			});
			await waitFor(() => {
				expect(screen.getByTestId("isConnected").textContent).toBe("true");
			});
			await act(async () => {
				screen.getByText("startSubscribe").click();
			});
			await waitFor(() => {
				expect(screen.getByTestId("isSubscribing").textContent).toBe("true");
			});

			await act(async () => {
				port.simulateDeviceRemoval();
			});

			await waitFor(() => {
				expect(screen.getByTestId("isConnected").textContent).toBe("false");
			});
			expect(screen.getByTestId("isSubscribing").textContent).toBe("false");
			expect(screen.getByTestId("port").textContent).toBe("null");
			expect(screen.getByTestId("error").textContent).toBe("null");
		});

		it("closes the port on unmount even while subscribing", async () => {
			const port = setupFakePort();
			const { unmount } = render(
				<SerialProvider>
					<MockConsumer />
				</SerialProvider>,
			);

			await act(async () => {
				screen.getByText("connect(with options)").click();
			});
			await waitFor(() => {
				expect(screen.getByTestId("isConnected").textContent).toBe("true");
			});
			await act(async () => {
				screen.getByText("startSubscribe").click();
			});
			expect(port.readable?.locked).toBe(true);

			unmount();

			await waitFor(() => {
				expect(port.isOpen).toBe(false);
			});
		});
	});

	describe("useSerialPort callback identity", () => {
		const IdentityConsumer = () => {
			const [, rerender] = useState(0);
			const [baudRate, setBaudRate] = useState(9600);
			const { connect, startSubscribe } = useSerialPort({
				options: { baudRate },
			});
			const seen = useState(() => new Set<unknown>())[0];
			useEffect(() => {
				seen.add(connect);
				seen.add(startSubscribe);
			});
			return (
				<div>
					<span data-testid="identities">{seen.size}</span>
					<button type="button" onClick={() => rerender((n) => n + 1)}>
						rerender
					</button>
					<button type="button" onClick={() => setBaudRate(115200)}>
						changeBaud
					</button>
					<button type="button" onClick={connect}>
						connect
					</button>
				</div>
			);
		};

		it("keeps connect and startSubscribe stable across re-renders while using the latest params", async () => {
			const mockPort = createMockPort();
			const { requestPort } = setupSerialMock(mockPort);
			render(
				<SerialProvider>
					<IdentityConsumer />
				</SerialProvider>,
			);

			await act(async () => {
				screen.getByText("rerender").click();
			});
			await act(async () => {
				screen.getByText("changeBaud").click();
			});
			expect(screen.getByTestId("identities").textContent).toBe("2");

			await act(async () => {
				screen.getByText("connect").click();
			});
			await waitFor(() => {
				expect(requestPort).toHaveBeenCalledTimes(1);
			});
			expect(mockPort.open).toHaveBeenCalledWith({ baudRate: 115200 });
		});
	});
});
