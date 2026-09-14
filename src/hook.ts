import { useCallback, useContext, useEffect, useRef } from "react";
import { SerialContext } from "./context";
import type {
	SerialConnectParams,
	StartReadingOptions,
	UseSerialPortParams,
	UseSerialPortReturn,
} from "./types";

// NOTE: an explicit `undefined` in an override must not shadow the hook param.
const withoutUndefined = <T extends object>(value: T): Partial<T> =>
	Object.fromEntries(
		Object.entries(value).filter(([, v]) => v !== undefined),
	) as Partial<T>;

export const useSerialPort = (
	params: UseSerialPortParams = {},
): UseSerialPortReturn => {
	const context = useContext(SerialContext);
	if (!context) {
		throw new Error("useSerialPort must be used within a SerialProvider");
	}

	// NOTE: keep the latest params in a ref so that connect/startReading stay
	// referentially stable even when callers pass inline option literals. The
	// ref is written in an effect, not during render, so a discarded concurrent
	// render cannot leave stale params behind.
	const paramsRef = useRef(params);
	useEffect(() => {
		paramsRef.current = params;
	});

	const { connect: contextConnect, startReading: contextStartReading } =
		context;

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

	return { ...context, connect, startReading };
};
