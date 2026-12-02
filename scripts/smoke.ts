// One real call: checks the credentials and saves the image. Costs about 58 neurons.
import { mkdirSync, writeFileSync } from "node:fs";
import { realProvider } from "./common.js";

const provider = realProvider();
const img = await provider.generate("a red fox reading a book in a cozy library, watercolor illustration");
const bytes = Buffer.from(img.base64, "base64");
mkdirSync("results/images", { recursive: true });
const magic = bytes.subarray(0, 4).toString("hex");
const ext = magic.startsWith("ffd8") ? "jpg" : magic === "89504e47" ? "png" : "bin";
writeFileSync(`results/images/smoke.${ext}`, bytes);
console.log(`ok: ${img.ms.toFixed(0)} ms, ${bytes.length} bytes, format ${ext} -> results/images/smoke.${ext}`);
