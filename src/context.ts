import { createContext } from "react";
import type { SerialConnectionValue, SerialDataValue } from "./types";

// NOTE: two contexts so that components that only watch the connection are
// not re-rendered on every receivedData flush while reading. Both values are
// derived from the same store snapshot in one provider render, so they never
// disagree about the moment they describe.
export const SerialConnectionContext = createContext<
	SerialConnectionValue | undefined
>(undefined);
SerialConnectionContext.displayName = "SerialConnectionContext";

export const SerialDataContext = createContext<SerialDataValue | undefined>(
	undefined,
);
SerialDataContext.displayName = "SerialDataContext";
