import { copyFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(process.cwd());
const dist = resolve(root, "dist");
const popupDist = resolve(dist, "popup");

mkdirSync(dist, { recursive: true });
mkdirSync(popupDist, { recursive: true });
copyFileSync(resolve(root, "manifest.json"), resolve(dist, "manifest.json"));
copyFileSync(resolve(root, "popup", "index.html"), resolve(popupDist, "index.html"));
