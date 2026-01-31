import fs from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// https://vite.dev/config/
export default defineConfig({
	server: {
		https: {
			key: fs.readFileSync("./localhost-key.pem"),
			cert: fs.readFileSync("./localhost.pem"),
		},
	},
	plugins: [react()],
});
