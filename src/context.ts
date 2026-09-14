import { createContext } from "react";
import type { UseSerialPortReturn } from "./types";

export const SerialContext = createContext<UseSerialPortReturn | undefined>(
	undefined,
);
SerialContext.displayName = "SerialContext";
