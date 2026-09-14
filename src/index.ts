// NOTE: the emitted .d.ts refers to the global SerialPort/SerialOptions types,
// so consumers need @types/w3c-web-serial even when their tsconfig sets
// `types`. `preserve="true"` keeps this directive in the declaration output.
/// <reference types="w3c-web-serial" preserve="true" />

export type { SerialErrorCode } from "./errors";
export { SerialError } from "./errors";
export { useSerialConnection, useSerialData, useSerialPort } from "./hook";
export type { SerialProviderProps } from "./provider";
export { SerialProvider } from "./provider";
export type {
	SerialConnectionActions,
	SerialConnectionState,
	SerialConnectionStatus,
	SerialConnectionValue,
	SerialConnectParams,
	SerialDataMode,
	SerialDataValue,
	SerialPortActions,
	SerialPortInfo,
	SerialPortState,
	SerialReceivedDataEntry,
	StartReadingOptions,
	UseSerialPortParams,
	UseSerialPortReturn,
} from "./types";
