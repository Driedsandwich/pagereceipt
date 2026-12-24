import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { slugSchema } from "../../../shared/policy.js";
import { AppError } from "../../../shared/runtime.js";
import { crawlError, crawlInput, readPaidPages } from "./crawl.js";

export function makeReadPaidPage(deps: Parameters<typeof readPaidPages>[1]) {
  return async (input: unknown) => {
    const parsed = crawlInput.extend({ slug: slugSchema }).safeParse(input);
    try {
      if (!parsed.success) throw new AppError("INVALID_TOOL_INPUT");
      for await (const page of readPaidPages({ ...parsed.data, pages: 1 }, deps)) {
        const structuredContent = page;
        return { structuredContent, content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }] };
      }
      throw new AppError("PAGES_UNAVAILABLE");
    } catch (error) {
      const structuredContent = crawlError(error);
      return {
        isError: true,
        structuredContent,
        content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }]
      };
    }
  };
}

export async function startCrawlerMcp(deps: Parameters<typeof readPaidPages>[1], transport: Transport = new StdioServerTransport()) {
  const server = new McpServer({ name: "concordium-paid-crawler", title: "PageReceipt", version: "0.0.0" });
  server.registerTool("read_paid_page", {
    description: "Pays once for an article using the configured Concordium testnet buyer. Returns the article and public payment receipt.",
    inputSchema: crawlInput.extend({ slug: slugSchema }).strict()
  }, makeReadPaidPage(deps));
  await server.connect(transport);
  return server;
}
