import { useCallback, useContext, useEffect, useRef } from "react";
import { SerialContext } from "./context";
import type { UseSerialPortParams, UseSerialPortReturn } from "./types";

export const useSerialPort = (
	params: UseSerialPortParams,
): UseSerialPortReturn => {
	const context = useContext(SerialContext);
	if (!context) {
		throw new Error("useSerialPort must be used within a SerialProvider");
	}

	// NOTE: keep the latest params in a ref so that connect/startSubscribe stay
	// referentially stable even when callers pass inline option literals. The
	// ref is written in an effect, not during render, so a discarded concurrent
	// render cannot leave stale params behind.
	const paramsRef = useRef(params);
	useEffect(() => {
		paramsRef.current = params;
	});

	const {
		isAvailableSerialApi,
		port,
		isConnecting,
		isConnected,
		isUserCancelled,
		isSubscribing,
		receivedData,
		error,
		connect: contextConnect,
		disconnect,
		write,
		startSubscribe: contextStartSubscribe,
		stopSubscribe,
		clearReceivedData,
	} = context;

	const connect = useCallback(() => {
		const { options, requestOptions } = paramsRef.current;
		return contextConnect({ options, requestOptions });
	}, [contextConnect]);

	const startSubscribe = useCallback(() => {
		const { maxReceivedDataCount, mode } = paramsRef.current;
		contextStartSubscribe({ maxReceivedDataCount, mode });
	}, [contextStartSubscribe]);

	return {
		isAvailableSerialApi,
		port,
		isConnecting,
		isConnected,
		isUserCancelled,
		isSubscribing,
		receivedData,
		error,
		connect,
		disconnect,
		write,
		startSubscribe,
		stopSubscribe,
		clearReceivedData,
	};
};
