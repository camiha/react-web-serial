import { useSerialPort } from "react-web-serial";

function App() {
	const {
		isConnecting,
		isConnected,
		isUserCancelled,
		connect,
		disconnect,
		write,
		startSubscribe,
		stopSubscribe,
		isSubscribing,
		receivedData,
		clearReceivedData,
	} = useSerialPort({
		options: { baudRate: 9600 },
	});

	return (
		<div>
			<dl>
				<div>
					<dt>isConnecting: </dt>
					<dd>{String(isConnecting)}</dd>
				</div>
				<div>
					<dt>isConnected: </dt>
					<dd>{String(isConnected)}</dd>
				</div>
				<div>
					<dt>isUserCancelled: </dt>
					<dd>{String(isUserCancelled)}</dd>
				</div>
				<div>
					<dt>isSubscribing: </dt>
					<dd>{String(isSubscribing)}</dd>
				</div>
			</dl>
			<button type="button" onClick={connect} disabled={isConnected}>
				Connect
			</button>
			<button type="button" onClick={disconnect} disabled={!isConnected}>
				Disconnect
			</button>
			<button type="button" onClick={() => write("a")} disabled={!isConnected}>
				Write
			</button>

			<button
				type="button"
				onClick={startSubscribe}
				disabled={!isConnected || isSubscribing}
			>
				Start Subscribe
			</button>
			<button
				type="button"
				onClick={stopSubscribe}
				disabled={!isConnected || !isSubscribing}
			>
				Stop Subscribe
			</button>
			<button
				type="button"
				onClick={clearReceivedData}
				disabled={receivedData.length === 0}
			>
				Clear Received Data
			</button>

			{receivedData.length > 0 && (
				<ul>
					{receivedData.map((entry) => (
						<li key={entry.timestamp.toISOString()}>
							{entry.timestamp.toISOString()} - {entry.value}
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

export default App;
