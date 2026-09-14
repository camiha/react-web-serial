import {
	type ReactNode,
	useEffect,
	useMemo,
	useState,
	useSyncExternalStore,
} from "react";
import { SerialContext } from "./context";
import { initialStoreState, SerialStore } from "./store";
import type { SerialPortInfo, UseSerialPortReturn } from "./types";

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
	const isAvailableSerialApi = useSyncExternalStore(
		subscribeToNothing,
		() => store.isAvailable,
		getServerAvailability,
	);

	useEffect(() => {
		return () => {
			void store.dispose();
		};
	}, [store]);

	const contextValue = useMemo<UseSerialPortReturn>(
		() => ({
			isAvailableSerialApi,
			status: state.status,
			port: state.port as SerialPortInfo | null,
			isConnecting: state.status === "connecting",
			isConnected: state.status === "connected",
			isUserCancelled: state.isUserCancelled,
			isReading: state.isReading,
			receivedData: state.receivedData,
			error: state.error,
			connect: store.connect,
			disconnect: store.disconnect,
			write: store.write,
			startReading: store.startReading,
			stopReading: store.stopReading,
			getPorts: store.getPorts,
			clearError: store.clearError,
			clearReceivedData: store.clearReceivedData,
		}),
		[store, state, isAvailableSerialApi],
	);

	// NOTE: <Context> as a provider is React 19 only. Use <Context.Provider> to
	// keep React 18 support (see peerDependencies).
	return (
		<SerialContext.Provider value={contextValue}>
			{children}
		</SerialContext.Provider>
	);
};
