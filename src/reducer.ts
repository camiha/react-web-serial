import type { SerialReceivedDataEntry, SerialReducerState } from "./types";

export type SerialReducerAction =
	| { type: "CONNECT_START" }
	| { type: "CONNECT_SUCCESS"; port: SerialPort }
	| { type: "CONNECT_CANCEL" }
	| { type: "CONNECT_ABORT" }
	| { type: "CONNECT_ERROR"; error: Error }
	| { type: "PORT_DISCONNECTED" }
	| { type: "DISCONNECT_SUCCESS" }
	| { type: "DISCONNECT_ERROR"; error: Error }
	| { type: "WRITE_ERROR"; error: Error }
	| { type: "SUBSCRIBE_REJECTED"; error: Error }
	| { type: "SUBSCRIBE_START" }
	| { type: "SUBSCRIBE_FINISH" }
	| { type: "SUBSCRIBE_ERROR"; error: Error }
	| {
			type: "RECEIVE_DATA";
			entries: SerialReceivedDataEntry[];
			maxReceivedDataCount: number;
	  }
	| { type: "CLEAR_RECEIVED_DATA" };

export const initialState: SerialReducerState = {
	port: null,
	isConnecting: false,
	isConnected: false,
	isUserCancelled: false,
	isSubscribing: false,
	receivedData: [],
	error: null,
};

export const serialReducer = (
	state: SerialReducerState,
	action: SerialReducerAction,
): SerialReducerState => {
	switch (action.type) {
		case "CONNECT_START":
			return {
				...state,
				isConnecting: true,
				isUserCancelled: false,
				error: null,
			};
		case "CONNECT_SUCCESS":
			return {
				...state,
				port: action.port,
				isConnecting: false,
				isConnected: true,
				isUserCancelled: false,
				error: null,
			};
		case "CONNECT_CANCEL":
			return {
				...state,
				isConnecting: false,
				isUserCancelled: true,
				error: null,
			};
		case "CONNECT_ERROR":
			return { ...state, isConnecting: false, error: action.error };
		case "CONNECT_ABORT":
			return {
				...state,
				port: null,
				isConnecting: false,
				isConnected: false,
				isUserCancelled: false,
				isSubscribing: false,
				error: null,
			};
		case "PORT_DISCONNECTED":
			// NOTE: fired by the SerialPort "disconnect" event (e.g. USB unplugged).
			// Keep `error` so a read error that preceded the event stays visible.
			return {
				...state,
				port: null,
				isConnecting: false,
				isConnected: false,
				isUserCancelled: false,
				isSubscribing: false,
			};
		case "DISCONNECT_SUCCESS":
			return {
				...state,
				port: null,
				isConnected: false,
				isSubscribing: false,
				error: null,
			};
		case "DISCONNECT_ERROR":
			// NOTE: close() failed, so the real port is most likely still open.
			// Keep the reference (and isConnected) so that disconnect() can be
			// retried; dropping it would leave nobody able to close the port.
			return {
				...state,
				isSubscribing: false,
				error: action.error,
			};
		case "WRITE_ERROR":
			return { ...state, error: action.error };
		case "SUBSCRIBE_REJECTED":
			// NOTE: startSubscribe() refused before a read loop began, so the
			// current isSubscribing (possibly true) is still accurate.
			return { ...state, error: action.error };
		case "SUBSCRIBE_START":
			return { ...state, isSubscribing: true, error: null };
		case "SUBSCRIBE_FINISH":
			return { ...state, isSubscribing: false };
		case "SUBSCRIBE_ERROR":
			return { ...state, isSubscribing: false, error: action.error };
		case "RECEIVE_DATA": {
			const { entries, maxReceivedDataCount: max } = action;
			if (entries.length === 0) return state;
			const merged = [...state.receivedData, ...entries];
			return {
				...state,
				receivedData:
					merged.length > max ? merged.slice(merged.length - max) : merged,
			};
		}
		case "CLEAR_RECEIVED_DATA":
			if (state.receivedData.length === 0) return state;
			return { ...state, receivedData: [] };
		default: {
			const _exhaustive: never = action;
			throw new Error(
				`Unexpected action: ${(_exhaustive as { type: string }).type}`,
			);
		}
	}
};
