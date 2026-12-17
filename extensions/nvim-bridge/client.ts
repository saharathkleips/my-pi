import { readdir, readFile, stat } from "node:fs/promises";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

type Channel = "jump" | "overseer" | "walkthrough";
export type Instance = { id: string; socket: string; focused: bigint };

export async function projectRoot(cwd: string) {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (await stat(join(dir, ".git")).catch(() => undefined)) return dir;
    if (dirname(dir) === dir) return cwd;
  }
}

function directory(channel: Channel) {
  return (
    process.env[`PI_NVIM_${channel.toUpperCase()}_DIR`] || join(homedir(), ".pi", `nvim-${channel}`)
  );
}

export async function discover(channel: Channel, root: string): Promise<Instance[]> {
  const dir = directory(channel);
  const names = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const instances: Instance[] = [];
  for (const name of names) {
    if (!/^\d+-\d+\.json$/.test(name)) continue;
    const file = join(dir, name);
    try {
      const meta = await stat(file, { bigint: true });
      if (!meta.isFile() || meta.size > 8192n) continue;
      const record = JSON.parse(await readFile(file, "utf8")) as { root?: string };
      if (record.root === root) {
        const id = name.slice(0, -5);
        instances.push({ id, socket: join(dir, `${id}.sock`), focused: meta.mtimeNs });
      }
    } catch {
      // The instance may have exited or replaced its record.
    }
  }
  return instances.sort((a, b) => (a.focused > b.focused ? -1 : a.focused < b.focused ? 1 : 0));
}

// Only connection failures are safe to skip; never retry a request after it may have been delivered.
export async function request(
  channel: Channel,
  instance: Instance,
  payload: object,
  options: { timeout?: number; limit?: number; requestLimit?: number; signal?: AbortSignal } = {},
): Promise<string | undefined> {
  const { timeout = 2500, limit = 256, requestLimit = 8192, signal } = options;
  signal?.throwIfAborted();
  const frame = `${JSON.stringify(payload)}\n`;
  if (Buffer.byteLength(frame) > requestLimit)
    throw new Error("Neovim request exceeds the size limit");
  try {
    return await new Promise<string>((resolve, reject) => {
      const client = createConnection({ path: instance.socket, signal });
      const timer = setTimeout(() => client.destroy(new Error("Neovim did not answer")), timeout);
      let reply = "";
      let connected = false;
      client.on("error", (error: NodeJS.ErrnoException) => {
        if (connected && (error.code === "ENOENT" || error.code === "ECONNREFUSED")) {
          reject(new Error("Neovim disconnected after receiving the request"));
        } else reject(error);
      });
      client.once("close", () => {
        clearTimeout(timer);
        reject(new Error("Neovim closed the connection"));
      });
      client.once("connect", () => {
        connected = true;
        client.write(frame);
      });
      client.setEncoding("utf8");
      client.on("data", (chunk) => {
        reply += chunk;
        const newline = reply.indexOf("\n");
        if (newline >= 0 && Buffer.byteLength(reply.slice(0, newline)) < limit) {
          resolve(reply.slice(0, newline));
        } else if (Buffer.byteLength(reply) < limit) return;
        else reject(new Error("Neovim reply exceeded the size limit"));
        client.destroy();
      });
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ECONNREFUSED") return undefined;
    if (code === "EACCES" || code === "EPERM") {
      throw new Error(
        `Cannot connect to Neovim. In nono, grant --allow-unix-socket-dir "${directory(channel)}".`,
      );
    }
    throw error;
  }
}
