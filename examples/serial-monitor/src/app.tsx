import { useState } from "react";
import { type SerialReceivedDataEntry, useSerialPort } from "react-web-serial";

const BAUD_RATES = [9600, 19200, 38400, 57600, 115200];

const formatValue = (entry: SerialReceivedDataEntry) =>
	entry.mode === "text"
		? entry.value
		: Array.from(entry.value, (byte) =>
				byte.toString(16).padStart(2, "0"),
			).join(" ");

function App() {
	const [baudRate, setBaudRate] = useState(9600);
	const {
		isAvailableSerialApi,
		status,
		isConnected,
		isReading,
		isUserCancelled,
		error,
		receivedData,
		connect,
		disconnect,
		write,
		startReading,
		stopReading,
		getPorts,
		clearError,
		clearReceivedData,
	} = useSerialPort({ options: { baudRate } });

	if (!isAvailableSerialApi) {
		return <p>Web Serial API is not supported in this browser.</p>;
	}

	// NOTE: reconnects to a device the user has already granted access to,
	// without showing the chooser. Safe to call outside a user gesture.
	const reconnect = async () => {
		const [port] = await getPorts();
		if (port) await connect({ port });
	};

	return (
		<div>
			<p>
				status: <strong>{status}</strong>
				{isReading && " (reading)"}
				{isUserCancelled && " (port selection cancelled)"}
			</p>

			{error && (
				<p role="alert">
					Error: {error.message}{" "}
					<button type="button" onClick={clearError}>
						Dismiss
					</button>
				</p>
			)}

			<label>
				Baud rate:{" "}
				<select
					value={baudRate}
					onChange={(e) => setBaudRate(Number(e.target.value))}
					disabled={status !== "idle"}
				>
					{BAUD_RATES.map((rate) => (
						<option key={rate} value={rate}>
							{rate}
						</option>
					))}
				</select>
			</label>

			<p>
				<button
					type="button"
					onClick={() => void connect()}
					disabled={status !== "idle"}
				>
					Connect
				</button>
				<button
					type="button"
					onClick={() => void reconnect()}
					disabled={status !== "idle"}
				>
					Reconnect (permitted port)
				</button>
				<button
					type="button"
					onClick={() => void disconnect()}
					disabled={status === "idle" || status === "disconnecting"}
				>
					Disconnect
				</button>
			</p>

			<p>
				<button
					type="button"
					onClick={() => void write("a")}
					disabled={!isConnected}
				>
					Write "a"
				</button>
				<button
					type="button"
					onClick={() => startReading()}
					disabled={!isConnected || isReading}
				>
					Start Reading
				</button>
				<button
					type="button"
					onClick={() => void stopReading()}
					disabled={!isReading}
				>
					Stop Reading
				</button>
				<button
					type="button"
					onClick={clearReceivedData}
					disabled={receivedData.length === 0}
				>
					Clear Received Data
				</button>
			</p>

			{receivedData.length > 0 && (
				<ul>
					{receivedData.map((entry, index) => (
						// NOTE: several chunks can share the same millisecond, so the
						// timestamp alone is not a unique key.
						// biome-ignore lint/suspicious/noArrayIndexKey: entries are append-only and have no natural id
						<li key={index}>
							{entry.timestamp.toISOString()} - {formatValue(entry)}
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

export default App;
