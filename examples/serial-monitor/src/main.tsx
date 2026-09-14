import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { SerialProvider } from "react-web-serial";
import App from "./app.tsx";

const root = document.getElementById("root");
if (!root) throw new Error("#root not found");

createRoot(root).render(
	<StrictMode>
		<SerialProvider>
			<App />
		</SerialProvider>
	</StrictMode>,
);
