import {
	type Context,
	useCallback,
	useContext,
	useEffect,
	useRef,
} from "react";
import { SerialConnectionContext, SerialDataContext } from "./context";
import type {
	SerialConnectionValue,
	SerialConnectParams,
	SerialDataValue,
	StartReadingOptions,
	UseSerialPortParams,
	UseSerialPortReturn,
} from "./types";

// NOTE: an explicit `undefined` in an override must not shadow the hook param.
const withoutUndefined = <T extends object>(value: T): Partial<T> =>
	Object.fromEntries(
		Object.entries(value).filter(([, v]) => v !== undefined),
	) as Partial<T>;

const useRequiredContext = <T>(
	context: Context<T | undefined>,
	hookName: string,
): T => {
	const value = useContext(context);
	if (!value) {
		throw new Error(`${hookName} must be used within a SerialProvider`);
	}
	return value;
};

const useConnection = (
	params: UseSerialPortParams,
	hookName: string,
): SerialConnectionValue => {
	const connection = useRequiredContext(SerialConnectionContext, hookName);

	// NOTE: keep the latest params in a ref so that connect/startReading stay
	// referentially stable even when callers pass inline option literals. The
	// ref is written in an effect, not during render, so a discarded concurrent
	// render cannot leave stale params behind.
	const paramsRef = useRef(params);
	useEffect(() => {
		paramsRef.current = params;
	});

	const { connect: contextConnect, startReading: contextStartReading } =
		connection;

	// NOTE: the hook params are defaults; an argument overrides them field by
	// field, so connect({ port }) still uses the hook's options.
	const connect = useCallback(
		(override?: SerialConnectParams) => {
			const { options, requestOptions } = paramsRef.current;
			return contextConnect({
				...withoutUndefined({ options, requestOptions }),
				...withoutUndefined(override ?? {}),
			});
		},
		[contextConnect],
	);

	const startReading = useCallback(
		(override?: StartReadingOptions) => {
			const { maxReceivedDataCount, mode } = paramsRef.current;
			return contextStartReading({
				...withoutUndefined({ maxReceivedDataCount, mode }),
				...withoutUndefined(override ?? {}),
			});
		},
		[contextStartReading],
	);

	return { ...connection, connect, startReading };
};

// NOTE: connection status and actions only. Components using this hook are
// not re-rendered when receivedData changes.
export const useSerialConnection = (
	params: UseSerialPortParams = {},
): SerialConnectionValue => useConnection(params, "useSerialConnection");

export const useSerialData = (): SerialDataValue =>
	useRequiredContext(SerialDataContext, "useSerialData");

export const useSerialPort = (
	params: UseSerialPortParams = {},
): UseSerialPortReturn => ({
	...useConnection(params, "useSerialPort"),
	...useRequiredContext(SerialDataContext, "useSerialPort"),
});
