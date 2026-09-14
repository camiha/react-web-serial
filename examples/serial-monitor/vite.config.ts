import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");

// NOTE: Web Serial needs a secure context. Use the local mkcert certificates
// when present (see README); otherwise fall back to plain http on localhost,
// which browsers also treat as secure.
const certPath = path.join(here, "localhost.pem");
const keyPath = path.join(here, "localhost-key.pem");
const https =
	fs.existsSync(certPath) && fs.existsSync(keyPath)
		? { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) }
		: undefined;

// NOTE: GitHub Pages serves this app under /react-web-serial/, so the deploy
// workflow sets BASE_PATH. Local dev and preview keep the default "/".
const base = process.env.BASE_PATH ?? "/";

// https://vite.dev/config/
export default defineConfig({
	base,
	plugins: [react()],
	resolve: {
		// NOTE: point the library at the working tree so the example always runs
		// the current source without a build or publish step.
		alias: {
			"react-web-serial": path.join(repoRoot, "src/index.ts"),
		},
		// NOTE: the library source would otherwise resolve `react` from the
		// repository's node_modules and load a second copy of React.
		dedupe: ["react", "react-dom"],
	},
	server: {
		https,
		fs: { allow: [repoRoot] },
	},
});
