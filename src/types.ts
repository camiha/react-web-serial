export type SerialDataMode = "text" | "binary";

export type SerialReceivedDataEntry =
	| { mode: "text"; timestamp: Date; value: string }
	| { mode: "binary"; timestamp: Date; value: Uint8Array };

export interface StartSubscribeOptions {
	maxReceivedDataCount?: number;
	mode?: SerialDataMode;
}

export type SerialPortInfo = Pick<SerialPort, "getInfo" | "forget">;

export interface SerialReducerState {
	port: SerialPort | null;
	isConnecting: boolean;
	isConnected: boolean;
	isUserCancelled: boolean;
	isSubscribing: boolean;
	receivedData: SerialReceivedDataEntry[];
	error: Error | null;
}

export interface SerialPortState {
	port: SerialPortInfo | null;
	isAvailableSerialApi: boolean;
	isConnecting: boolean;
	isConnected: boolean;
	isUserCancelled: boolean;
	isSubscribing: boolean;
	receivedData: SerialReceivedDataEntry[];
	error: Error | null;
}

export interface SerialPortActions {
	disconnect: () => Promise<void>;
	write: (data: string | Uint8Array) => Promise<boolean>;
	startSubscribe: (options?: StartSubscribeOptions) => void;
	stopSubscribe: () => Promise<void>;
	clearReceivedData: () => void;
}

export interface UseSerialPortParams {
	options: SerialOptions;
	requestOptions?: SerialPortRequestOptions;
	maxReceivedDataCount?: number;
	mode?: SerialDataMode;
}

export interface UseSerialPortReturn
	extends SerialPortState,
		Omit<SerialPortActions, "startSubscribe"> {
	connect: () => Promise<void>;
	// NOTE: the hook binds `maxReceivedDataCount` and `mode` from its params,
	// so its startSubscribe takes no arguments (unlike SerialContextValue).
	startSubscribe: () => void;
}

export interface SerialContextValue extends SerialPortState, SerialPortActions {
	connect: (params?: UseSerialPortParams) => Promise<void>;
}
