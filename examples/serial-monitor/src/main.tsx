import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { SerialProvider } from "../../../src/provider";
import App from "./app.tsx";

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<SerialProvider>
			<App />
		</SerialProvider>
	</StrictMode>,
);
