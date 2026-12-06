import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { HakoniwaClient } from "./client.ts";
import { loadMcpConfig } from "./config.ts";
import { buildMcpServer } from "./server.ts";

const config = loadMcpConfig(process.env);
const client = new HakoniwaClient(config);
const info = await client.info();
const server = buildMcpServer(info, client);
const transport = new StdioServerTransport();
await server.connect(transport);
