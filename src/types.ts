export type SerialDataMode = "text" | "binary";

// NOTE: `id` increases by one per entry for the lifetime of the store and is
// never reused, so it is a stable React key even after old entries are
// trimmed away; several chunks can share the same timestamp.
export type SerialReceivedDataEntry =
	| { id: number; mode: "text"; timestamp: Date; value: string }
	| { id: number; mode: "binary"; timestamp: Date; value: Uint8Array };

export type SerialConnectionStatus =
	| "idle"
	| "connecting"
	| "connected"
	| "disconnecting";

export type SerialPortInfo = Pick<SerialPort, "getInfo" | "forget">;

export interface SerialConnectParams {
	options?: SerialOptions;
	requestOptions?: SerialPortRequestOptions;
	// NOTE: pass a port obtained from getPorts() to reconnect to an already
	// permitted device without showing the chooser. Unlike a chooser-based
	// connect, this may be called from an effect.
	port?: SerialPort;
}

export interface StartReadingOptions {
	// NOTE: counts chunks as delivered by the port, not lines or bytes. How many
	// bytes one chunk holds depends on the baud rate and the OS buffer.
	maxReceivedDataCount?: number;
	mode?: SerialDataMode;
	// NOTE: raw chunks before decoding and buffering, for callers that need
	// their own framing. Bound to this read session.
	onChunk?: (chunk: Uint8Array) => void;
}

export interface SerialConnectionState {
	isSerialSupported: boolean;
	status: SerialConnectionStatus;
	port: SerialPortInfo | null;
	isConnecting: boolean;
	isConnected: boolean;
	isUserCancelled: boolean;
	isReading: boolean;
	error: Error | null;
}

// NOTE: every action reports its outcome through its return value; `error`
// keeps the last failure for display. The two serve different consumers.
export interface SerialConnectionActions {
	connect: (params?: SerialConnectParams) => Promise<boolean>;
	disconnect: () => Promise<boolean>;
	write: (data: string | Uint8Array) => Promise<boolean>;
	startReading: (options?: StartReadingOptions) => boolean;
	stopReading: () => Promise<void>;
	getPorts: () => Promise<SerialPort[]>;
	clearError: () => void;
}

// NOTE: connection status and actions only. Components that use this value
// (useSerialConnection) are not re-rendered when receivedData changes.
export interface SerialConnectionValue
	extends SerialConnectionState,
		SerialConnectionActions {}

export interface SerialDataValue {
	receivedData: SerialReceivedDataEntry[];
	clearReceivedData: () => void;
}

export interface SerialPortState extends SerialConnectionState {
	receivedData: SerialReceivedDataEntry[];
}

export interface SerialPortActions extends SerialConnectionActions {
	clearReceivedData: () => void;
}

// NOTE: defaults for connect() and startReading(); an argument passed to
// either call overrides them field by field.
export interface UseSerialPortParams {
	options?: SerialOptions;
	requestOptions?: SerialPortRequestOptions;
	maxReceivedDataCount?: number;
	mode?: SerialDataMode;
}

export interface UseSerialPortReturn
	extends SerialPortState,
		SerialPortActions {}
