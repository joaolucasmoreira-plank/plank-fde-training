import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import {
  bounds,
  boundsProxy,
  OutOfBoundsError,
  refusedHeader,
  type BoundsProxy,
} from "./bounds";
import type { Resolve } from "./web";

/** A resolver from a fixed table, counting its lookups. */
function table(answers: Record<string, string[]>) {
  const calls: string[] = [];
  const resolve: Resolve = async (hostname) => {
    calls.push(hostname);
    const addresses = answers[hostname];
    if (addresses === undefined) throw new Error(`${hostname} not found`);
    return addresses.map((address) => ({
      address,
      family: address.includes(":") ? 6 : 4,
    }));
  };
  return { resolve, calls };
}

const { resolve } = table({
  "portal.example.com": ["93.184.216.34"],
  "public.example.com": ["93.184.216.35"],
  "intranet.example.com": ["93.184.216.36", "10.0.0.5"],
});

describe("bounds", () => {
  it("allows the start site, even when it's private", async () => {
    await expect(
      bounds("https://portal.example.com/login", { resolve })(
        "https://portal.example.com/requests?page=2",
      ),
    ).resolves.toBeUndefined();
    await expect(
      bounds("http://localhost:3000/", { resolve })(
        "http://localhost:3000/admin",
      ),
    ).resolves.toBeUndefined();
    await expect(
      bounds("http://127.0.0.1:8080/", { resolve })("ws://127.0.0.1:8080/live"),
    ).resolves.toBeUndefined();
  });

  it("allows a public address", async () => {
    const check = bounds("https://portal.example.com/", { resolve });
    await expect(
      check("https://public.example.com/page"),
    ).resolves.toBeUndefined();
    await expect(check("http://93.184.216.40/")).resolves.toBeUndefined();
  });

  it.each([
    ["http://192.168.1.1/", "192.168.1.1 is an internal address"],
    ["http://127.0.0.1/", "127.0.0.1 is an internal address"],
    ["http://[::1]:8080/", "::1 is an internal address"],
    ["http://localhost/", "localhost is an internal address"],
    ["http://intranet.example.com/", "intranet.example.com (10.0.0.5)"],
    ["ws://10.0.0.1/socket", "10.0.0.1 is an internal address"],
  ])("blocks the private address %s, naming it", async (url, reason) => {
    const error = await bounds("https://portal.example.com/", { resolve })(
      url,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OutOfBoundsError);
    expect((error as Error).message).toContain(`${url} is out of bounds`);
    expect((error as Error).message).toContain(reason);
  });

  it("blocks another port, or scheme, of a private start site", async () => {
    const check = bounds("http://localhost:3000/", { resolve });
    await expect(check("http://localhost:5432/")).rejects.toThrow(
      "http://localhost:5432/ is out of bounds",
    );
    await expect(check("https://localhost:3000/")).rejects.toThrow(
      OutOfBoundsError,
    );
  });

  it.each([
    "file:///etc/passwd",
    "data:text/html,<h1>Hi</h1>",
    "javascript:alert(1)",
    "ftp://public.example.com/",
    "chrome://settings",
    "not an address",
  ])("blocks %s", async (url) => {
    await expect(
      bounds("https://portal.example.com/", { resolve })(url),
    ).rejects.toThrow(`${url} is out of bounds`);
  });

  it("blocks a name that doesn't resolve", async () => {
    await expect(
      bounds("https://portal.example.com/", { resolve })(
        "https://nowhere.example.com/",
      ),
    ).rejects.toThrow("nowhere.example.com not found");
  });

  it("looks a name up once while its answer is fresh", async () => {
    const counted = table({ "public.example.com": ["93.184.216.35"] });
    const check = bounds("https://portal.example.com/", {
      resolve: counted.resolve,
    });
    await check("https://public.example.com/a");
    await check("https://public.example.com/b");
    expect(counted.calls).toEqual(["public.example.com"]);
  });

  it("refuses a start site that isn't http or https", () => {
    expect(() => bounds("file:///etc/passwd")).toThrow(
      "The start site must be http or https",
    );
  });
});

describe("boundsProxy", () => {
  const servers: Server[] = [];
  let proxy: BoundsProxy | undefined;

  afterEach(async () => {
    await proxy?.close();
    proxy = undefined;
    for (const server of servers.splice(0)) server.close();
  });

  /** A server on 127.0.0.1 that answers its path, and logs every request. */
  async function site(name: string, hits: string[]): Promise<string> {
    const server = createServer((req, res) => {
      hits.push(req.url ?? "");
      res.end(`${name} ${req.url}`);
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  /** Sends a request for `url` through the proxy, as Chrome does. */
  function viaProxy(
    url: string,
  ): Promise<{ status: number; refused: boolean; body: string }> {
    const { port } = new URL(proxy!.url);
    return new Promise((done, fail) => {
      request({ host: "127.0.0.1", port, path: url }, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () =>
          done({
            status: res.statusCode ?? 0,
            refused: res.headers[refusedHeader] !== undefined,
            body,
          }),
        );
      })
        .on("error", fail)
        .end();
    });
  }

  /** Opens a CONNECT tunnel through the proxy, as Chrome does for https. */
  function tunnel(hostPort: string): Promise<number> {
    const { port } = new URL(proxy!.url);
    return new Promise((done, fail) => {
      request({ host: "127.0.0.1", port, method: "CONNECT", path: hostPort })
        .on("connect", (res, socket) => {
          socket.destroy();
          done(res.statusCode ?? 0);
        })
        .on("error", fail)
        .end();
    });
  }

  it("passes on a request to the start site and refuses one to another port", async () => {
    const startHits: string[] = [];
    const secretHits: string[] = [];
    const start = await site("start", startHits);
    const secret = await site("secret", secretHits);
    const check = bounds(`${start}/`, { resolve });
    proxy = await boundsProxy(`${start}/`, check, { resolve });

    await expect(viaProxy(`${start}/page?x=1`)).resolves.toEqual({
      status: 200,
      refused: false,
      body: "start /page?x=1",
    });

    const refused = await viaProxy(`${secret}/secret`);
    expect(refused.status).toBe(403);
    expect(refused.refused).toBe(true);
    expect(refused.body).toContain(`${secret}/secret is out of bounds`);
    expect(proxy.refused.map((error) => error.message)).toEqual([refused.body]);

    expect(startHits).toEqual(["/page?x=1"]);
    expect(secretHits).toEqual([]);
  });

  it("tunnels to the start site and refuses a tunnel to another port", async () => {
    const secretHits: string[] = [];
    const start = await site("start", []);
    const secret = await site("secret", secretHits);
    proxy = await boundsProxy(`${start}/`, bounds(`${start}/`, { resolve }), {
      resolve,
    });

    await expect(tunnel(new URL(start).host)).resolves.toBe(200);
    await expect(tunnel(new URL(secret).host)).resolves.toBe(403);
    expect(proxy.refused[0].message).toContain(
      `${new URL(secret).host}/ is out of bounds`,
    );
    expect(secretHits).toEqual([]);
  });

  it("connects only to the address it checked, so a changed DNS answer is refused", async () => {
    const secretHits: string[] = [];
    const start = await site("start", []);
    const secret = await site("secret", secretHits);
    // Public when bounds asks, this machine when the proxy connects.
    let lookups = 0;
    const rebinding: Resolve = async () => [
      { address: lookups++ === 0 ? "93.184.216.34" : "127.0.0.1", family: 4 },
    ];
    proxy = await boundsProxy(
      `${start}/`,
      bounds(`${start}/`, { resolve: rebinding }),
      { resolve: rebinding },
    );

    const port = new URL(secret).port;
    const answer = await viaProxy(`http://rebind.test:${port}/`);
    expect(answer).toMatchObject({ status: 403, refused: true });
    expect(answer.body).toContain(
      `http://rebind.test:${port}/ is out of bounds: rebind.test (127.0.0.1)`,
    );
    await expect(tunnel(`rebind.test:${port}`)).resolves.toBe(403);
    expect(secretHits).toEqual([]);
    expect(proxy.refused.map((error) => error.message)).toEqual([
      expect.stringContaining("rebind.test (127.0.0.1) is an internal address"),
      expect.stringContaining("rebind.test (127.0.0.1) is an internal address"),
    ]);
  });

  it("keeps the start site's name on the addresses it had at the start", async () => {
    const startHits: string[] = [];
    const start = await site("start", startHits);
    const port = new URL(start).port;
    const lookups: string[] = [];
    // The start site's name moves to a public address after the run starts.
    const moving: Resolve = async (hostname) => {
      lookups.push(hostname);
      return [
        {
          address: lookups.length === 1 ? "127.0.0.1" : "93.184.216.34",
          family: 4,
        },
      ];
    };
    const home = `http://portal.test:${port}/`;
    proxy = await boundsProxy(home, bounds(home, { resolve: moving }), {
      resolve: moving,
    });

    await expect(viaProxy(`${home}a`)).resolves.toMatchObject({
      status: 200,
      body: "start /a",
    });
    await expect(tunnel(`portal.test:${port}`)).resolves.toBe(200);
    expect(lookups).toEqual(["portal.test"]);
    expect(startHits).toEqual(["/a"]);
  });

  it("keeps the latest 100 refusals and counts them all", async () => {
    const start = await site("start", []);
    proxy = await boundsProxy(`${start}/`, bounds(`${start}/`, { resolve }), {
      resolve,
    });

    for (let i = 0; i < 105; i += 1) {
      await viaProxy(`http://10.0.0.1/${i}`);
    }
    expect(proxy.refusals()).toBe(105);
    expect(proxy.refused).toHaveLength(100);
    expect(proxy.refused[0].message).toContain("http://10.0.0.1/5 ");
  });
});
