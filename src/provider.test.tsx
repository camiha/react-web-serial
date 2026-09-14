import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSerialConnection, useSerialData, useSerialPort } from "./hook";
import { SerialProvider } from "./provider";
import { FakeSerialPort } from "./test/fake-serial-port";
import type { UseSerialPortParams } from "./types";

// NOTE: the provider builds its store from navigator.serial, so each test
// installs a fake Serial there. The port is a FakeSerialPort built on real
// Web Streams so that locks and the "disconnect" event behave as in Chromium.
const originalSerial = Object.getOwnPropertyDescriptor(navigator, "serial");

const installSerial = (
	port: FakeSerialPort | null = new FakeSerialPort(),
	getPorts: SerialPort[] = [],
) => {
	const requestPort = vi.fn(() =>
		port
			? Promise.resolve(port.asSerialPort())
			: Promise.reject(new DOMException("No port", "NotFoundError")),
	);
	Object.defineProperty(navigator, "serial", {
		value: { requestPort, getPorts: vi.fn().mockResolvedValue(getPorts) },
		writable: true,
		configurable: true,
	});
	return { requestPort };
};

const removeSerial = () => {
	// @ts-expect-error -- simulate a browser without Web Serial
	delete navigator.serial;
};

afterEach(() => {
	cleanup();
	if (originalSerial) {
		Object.defineProperty(navigator, "serial", originalSerial);
	} else {
		removeSerial();
	}
});

const Consumer = ({ params }: { params?: UseSerialPortParams }) => {
	const serial = useSerialPort(params);
	const [lastResult, setLastResult] = useState("");
	const report = (promise: Promise<boolean> | boolean) =>
		Promise.resolve(promise).then((result) => setLastResult(String(result)));

	return (
		<div>
			<span data-testid="isSerialSupported">
				{String(serial.isSerialSupported)}
			</span>
			<span data-testid="status">{serial.status}</span>
			<span data-testid="isConnecting">{String(serial.isConnecting)}</span>
			<span data-testid="isConnected">{String(serial.isConnected)}</span>
			<span data-testid="isUserCancelled">
				{String(serial.isUserCancelled)}
			</span>
			<span data-testid="isReading">{String(serial.isReading)}</span>
			<span data-testid="port">{serial.port ? "exists" : "null"}</span>
			<span data-testid="error">{serial.error?.message ?? "null"}</span>
			<span data-testid="receivedData">
				{JSON.stringify(
					serial.receivedData.map((d) =>
						d.mode === "binary" ? Array.from(d.value) : d.value,
					),
				)}
			</span>
			<span data-testid="lastResult">{lastResult}</span>
			<button type="button" onClick={() => report(serial.connect())}>
				connect
			</button>
			<button
				type="button"
				onClick={() =>
					report(serial.connect({ options: { baudRate: 115200 } }))
				}
			>
				connect(115200)
			</button>
			<button type="button" onClick={() => report(serial.disconnect())}>
				disconnect
			</button>
			<button type="button" onClick={() => report(serial.write("hello"))}>
				write
			</button>
			<button type="button" onClick={() => report(serial.startReading())}>
				startReading
			</button>
			<button
				type="button"
				onClick={() => report(serial.startReading({ mode: "binary" }))}
			>
				startReading(binary)
			</button>
			<button type="button" onClick={() => void serial.stopReading()}>
				stopReading
			</button>
			<button type="button" onClick={serial.clearError}>
				clearError
			</button>
			<button type="button" onClick={serial.clearReceivedData}>
				clearReceivedData
			</button>
		</div>
	);
};

const renderConsumer = (
	params: UseSerialPortParams = { options: { baudRate: 9600 } },
	strict = false,
) => {
	const tree = (
		<SerialProvider>
			<Consumer params={params} />
		</SerialProvider>
	);
	return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
};

const click = (label: string) =>
	act(async () => {
		screen.getByText(label).click();
	});

const text = (testId: string) => screen.getByTestId(testId).textContent;

const expectText = (testId: string, expected: string) =>
	waitFor(() => expect(text(testId)).toBe(expected));

describe("SerialProvider", () => {
	describe("Web Serial API availability", () => {
		it("isSerialSupported is true when navigator.serial exists", () => {
			installSerial();
			renderConsumer();
			expect(text("isSerialSupported")).toBe("true");
		});

		it("isSerialSupported is false and connect fails when navigator.serial is missing", async () => {
			removeSerial();
			renderConsumer();
			expect(text("isSerialSupported")).toBe("false");
			await click("connect");
			await expectText("lastResult", "false");
			expect(text("error")).toBe(
				"Web Serial API is not available in this browser",
			);
		});
	});

	describe("state reflection", () => {
		it("renders status and the derived flags through connect and disconnect", async () => {
			const port = new FakeSerialPort();
			installSerial(port);
			renderConsumer();
			expect(text("status")).toBe("idle");

			await click("connect");
			await expectText("status", "connected");
			expect(text("isConnected")).toBe("true");
			expect(text("isConnecting")).toBe("false");
			expect(text("port")).toBe("exists");
			expect(text("lastResult")).toBe("true");
			expect(port.openCalls).toEqual([{ baudRate: 9600 }]);

			await click("disconnect");
			await expectText("status", "idle");
			expect(text("isConnected")).toBe("false");
			expect(text("port")).toBe("null");
			expect(port.isOpen).toBe(false);
		});

		it("renders isUserCancelled when the chooser is dismissed", async () => {
			installSerial(null);
			renderConsumer();
			await click("connect");
			await expectText("isUserCancelled", "true");
			expect(text("error")).toBe("null");
			expect(text("lastResult")).toBe("false");
		});

		it("renders store errors and clears them with clearError", async () => {
			installSerial();
			renderConsumer();
			await click("write");
			await expectText("error", "Port is not writable");
			expect(text("lastResult")).toBe("false");
			await click("clearError");
			await expectText("error", "null");
		});

		it("renders state changes that happen outside React when the device is removed", async () => {
			const port = new FakeSerialPort();
			installSerial(port);
			renderConsumer();
			await click("connect");
			await expectText("isConnected", "true");
			await click("startReading");
			await expectText("isReading", "true");

			await act(async () => {
				port.simulateDeviceRemoval();
			});

			await expectText("status", "idle");
			expect(text("isReading")).toBe("false");
			expect(text("port")).toBe("null");
			expect(text("error")).toBe("null");
		});
	});

	describe("received data", () => {
		it("renders chunks received after startReading", async () => {
			const port = new FakeSerialPort();
			installSerial(port);
			renderConsumer();
			await click("connect");
			await expectText("isConnected", "true");
			await click("startReading");
			await expectText("isReading", "true");

			await act(async () => {
				port.emit("hello");
			});
			await expectText("receivedData", JSON.stringify(["hello"]));

			await click("stopReading");
			await expectText("isReading", "false");
			expect(port.readable?.locked).toBe(false);
		});

		it("uses the hook's mode and maxReceivedDataCount", async () => {
			const port = new FakeSerialPort();
			installSerial(port);
			renderConsumer({
				options: { baudRate: 9600 },
				mode: "binary",
				maxReceivedDataCount: 2,
			});
			await click("connect");
			await expectText("isConnected", "true");
			await click("startReading");

			await act(async () => {
				port.emit(new Uint8Array([1]));
			});
			await expectText("receivedData", JSON.stringify([[1]]));
			await act(async () => {
				port.emit(new Uint8Array([2]));
				port.emit(new Uint8Array([3]));
			});
			await expectText("receivedData", JSON.stringify([[2], [3]]));
		});

		it("clears the history with clearReceivedData", async () => {
			const port = new FakeSerialPort();
			installSerial(port);
			renderConsumer();
			await click("connect");
			await expectText("isConnected", "true");
			await click("startReading");
			await act(async () => {
				port.emit("a");
			});
			await expectText("receivedData", JSON.stringify(["a"]));
			await click("clearReceivedData");
			await expectText("receivedData", "[]");
		});

		it("receives data under StrictMode", async () => {
			const port = new FakeSerialPort();
			installSerial(port);
			renderConsumer(undefined, true);
			await click("connect");
			await expectText("isConnected", "true");
			await click("startReading");
			await act(async () => {
				port.emit("hello");
			});
			await expectText("receivedData", JSON.stringify(["hello"]));
			expect(port.openCalls).toHaveLength(1);
		});
	});

	describe("useSerialPort params", () => {
		it("fails with options-required when neither the hook nor connect provides options", async () => {
			installSerial();
			renderConsumer({});
			await click("connect");
			await expectText("lastResult", "false");
			expect(text("error")).toMatch(/SerialOptions are required/);
		});

		it("an argument passed to connect overrides the hook params field by field", async () => {
			const port = new FakeSerialPort();
			const { requestPort } = installSerial(port);
			renderConsumer({
				options: { baudRate: 9600 },
				requestOptions: { filters: [{ usbVendorId: 0x2341 }] },
			});
			await click("connect(115200)");
			await expectText("isConnected", "true");
			expect(port.openCalls).toEqual([{ baudRate: 115200 }]);
			expect(requestPort).toHaveBeenCalledWith({
				filters: [{ usbVendorId: 0x2341 }],
			});
		});

		it("connect({ port }) uses the hook's options without the chooser", async () => {
			const permitted = new FakeSerialPort();
			const { requestPort } = installSerial(new FakeSerialPort(), [
				permitted.asSerialPort(),
			]);
			const Reconnect = () => {
				const { connect, getPorts, status } = useSerialPort({
					options: { baudRate: 9600 },
				});
				return (
					<div>
						<span data-testid="status">{status}</span>
						<button
							type="button"
							onClick={async () => {
								const [port] = await getPorts();
								await connect({ port });
							}}
						>
							reconnect
						</button>
					</div>
				);
			};
			render(
				<SerialProvider>
					<Reconnect />
				</SerialProvider>,
			);
			await click("reconnect");
			await expectText("status", "connected");
			expect(requestPort).not.toHaveBeenCalled();
			expect(permitted.openCalls).toEqual([{ baudRate: 9600 }]);
		});

		it("keeps connect and startReading stable across re-renders while using the latest params", async () => {
			const port = new FakeSerialPort();
			installSerial(port);
			const Identity = () => {
				const [baudRate, setBaudRate] = useState(9600);
				const { connect, startReading } = useSerialPort({
					options: { baudRate },
				});
				const seen = useState(() => new Set<unknown>())[0];
				useEffect(() => {
					seen.add(connect);
					seen.add(startReading);
				});
				return (
					<div>
						<span data-testid="identities">{seen.size}</span>
						<button type="button" onClick={() => setBaudRate(115200)}>
							changeBaud
						</button>
						<button type="button" onClick={() => void connect()}>
							connect
						</button>
					</div>
				);
			};
			render(
				<SerialProvider>
					<Identity />
				</SerialProvider>,
			);
			await click("changeBaud");
			expect(text("identities")).toBe("2");
			await click("connect");
			await waitFor(() =>
				expect(port.openCalls).toEqual([{ baudRate: 115200 }]),
			);
		});

		it("throws when used outside SerialProvider", () => {
			const spy = vi.spyOn(console, "error").mockImplementation(() => {});
			try {
				expect(() => render(<Consumer />)).toThrow(
					"useSerialPort must be used within a SerialProvider",
				);
			} finally {
				spy.mockRestore();
			}
		});
	});

	describe("useSerialConnection and useSerialData", () => {
		const ConnectionOnly = ({ renders }: { renders: { count: number } }) => {
			const { status, connect, startReading } = useSerialConnection({
				options: { baudRate: 9600 },
			});
			renders.count++;
			return (
				<div>
					<span data-testid="connection-status">{status}</span>
					<button type="button" onClick={() => void connect()}>
						connect-only
					</button>
					<button type="button" onClick={() => startReading()}>
						read-only
					</button>
				</div>
			);
		};
		const DataOnly = ({ renders }: { renders: { count: number } }) => {
			const { receivedData } = useSerialData();
			renders.count++;
			return <span data-testid="data-count">{receivedData.length}</span>;
		};

		it("does not re-render connection-only consumers when receivedData changes", async () => {
			const port = new FakeSerialPort();
			installSerial(port);
			const connectionRenders = { count: 0 };
			const dataRenders = { count: 0 };
			render(
				<SerialProvider>
					<ConnectionOnly renders={connectionRenders} />
					<DataOnly renders={dataRenders} />
				</SerialProvider>,
			);

			await click("connect-only");
			await expectText("connection-status", "connected");
			await click("read-only");
			await waitFor(() => expect(connectionRenders.count).toBeGreaterThan(0));
			const connectionBefore = connectionRenders.count;
			const dataBefore = dataRenders.count;

			for (const chunk of ["a", "b", "c"]) {
				await act(async () => {
					port.emit(chunk);
				});
				await new Promise((r) => setTimeout(r, 30));
			}
			await expectText("data-count", "3");

			expect(dataRenders.count).toBeGreaterThan(dataBefore);
			expect(connectionRenders.count).toBe(connectionBefore);
		});

		it("useSerialPort combines both and applies the hook params", async () => {
			const port = new FakeSerialPort();
			installSerial(port);
			renderConsumer({ options: { baudRate: 19200 } });
			await click("connect");
			await expectText("isConnected", "true");
			expect(port.openCalls).toEqual([{ baudRate: 19200 }]);
			await click("startReading");
			await act(async () => {
				port.emit("x");
			});
			await expectText("receivedData", JSON.stringify(["x"]));
		});

		it("throw when used outside SerialProvider", () => {
			const spy = vi.spyOn(console, "error").mockImplementation(() => {});
			try {
				const renders = { count: 0 };
				expect(() => render(<ConnectionOnly renders={renders} />)).toThrow(
					"useSerialConnection must be used within a SerialProvider",
				);
				expect(() => render(<DataOnly renders={renders} />)).toThrow(
					"useSerialData must be used within a SerialProvider",
				);
			} finally {
				spy.mockRestore();
			}
		});
	});

	describe("unmount", () => {
		it("closes the port on unmount even while reading", async () => {
			const port = new FakeSerialPort();
			installSerial(port);
			const { unmount } = renderConsumer();
			await click("connect");
			await expectText("isConnected", "true");
			await click("startReading");
			await expectText("isReading", "true");
			expect(port.readable?.locked).toBe(true);

			unmount();

			await waitFor(() => expect(port.isOpen).toBe(false));
		});
	});
});
