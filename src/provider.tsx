import {
	type ReactNode,
	useEffect,
	useMemo,
	useState,
	useSyncExternalStore,
} from "react";
import { SerialConnectionContext, SerialDataContext } from "./context";
import { initialStoreState, SerialStore } from "./store";
import type {
	SerialConnectionValue,
	SerialDataValue,
	SerialPortInfo,
} from "./types";

export interface SerialProviderProps {
	children: ReactNode;
}

const getServerSnapshot = () => initialStoreState;
const subscribeToNothing = () => () => {};
const getServerAvailability = () => false;

// NOTE: the provider owns no serial state of its own. It subscribes to the
// store with useSyncExternalStore and forwards commands to it, so that a
// re-render or StrictMode's double effects can never open, close or re-lock
// the port.
export const SerialProvider = ({ children }: SerialProviderProps) => {
	const [store] = useState(() => new SerialStore());

	const state = useSyncExternalStore(
		store.subscribe,
		store.getSnapshot,
		getServerSnapshot,
	);
	// NOTE: report `false` on the server and during hydration so the markup
	// matches; the client value takes over right after hydration.
	const isSerialSupported = useSyncExternalStore(
		subscribeToNothing,
		() => store.isAvailable,
		getServerAvailability,
	);

	useEffect(() => {
		return () => {
			void store.dispose();
		};
	}, [store]);

	// NOTE: keyed on the connection fields only, so its identity survives a
	// receivedData flush and connection-only consumers are left alone.
	const connection = useMemo<SerialConnectionValue>(
		() => ({
			isSerialSupported,
			status: state.status,
			port: state.port as SerialPortInfo | null,
			isConnecting: state.status === "connecting",
			isConnected: state.status === "connected",
			isUserCancelled: state.isUserCancelled,
			isReading: state.isReading,
			error: state.error,
			connect: store.connect,
			disconnect: store.disconnect,
			write: store.write,
			startReading: store.startReading,
			stopReading: store.stopReading,
			getPorts: store.getPorts,
			clearError: store.clearError,
		}),
		[
			store,
			isSerialSupported,
			state.status,
			state.port,
			state.isUserCancelled,
			state.isReading,
			state.error,
		],
	);

	const data = useMemo<SerialDataValue>(
		() => ({
			receivedData: state.receivedData,
			clearReceivedData: store.clearReceivedData,
		}),
		[store, state.receivedData],
	);

	// NOTE: <Context> as a provider is React 19 only. Use <Context.Provider> to
	// keep React 18 support (see peerDependencies).
	return (
		<SerialConnectionContext.Provider value={connection}>
			<SerialDataContext.Provider value={data}>
				{children}
			</SerialDataContext.Provider>
		</SerialConnectionContext.Provider>
	);
};
