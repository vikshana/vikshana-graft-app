import { isReadOnlyTool } from './toolFilter';

interface ToolRequest {
  name: string;
  arguments?: Record<string, unknown>;
}

function describeChange({ name, arguments: args }: ToolRequest): string {
  const dashboard = args?.dashboard as { title?: string; uid?: string; spec?: { title?: string } } | undefined;
  const title = dashboard?.title ?? dashboard?.spec?.title ?? args?.title;
  const uid = dashboard?.uid ?? args?.uid;
  const folderUid = args?.folderUid;
  const fields = Object.entries({ Title: title, UID: uid, 'Folder UID': folderUid })
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0)
    .map(([label, value]) => `\n${label}: ${JSON.stringify(value.slice(0, 120))}`)
    .join('');
  return `Allow this Grafana tool to change data?\nTool: ${JSON.stringify(name)}${fields}`;
}

export function requireToolApproval<T>(
  client: { callTool: (request: ToolRequest) => Promise<T> },
  confirm: (message: string) => boolean | Promise<boolean>,
): typeof client {
  let declined = false;
  return {
    async callTool(request) {
      if (!isReadOnlyTool(request.name)) {
        const approved = !declined && await confirm(describeChange(request));
        if (!approved || declined) {
          declined = true;
          throw new Error('Grafana tool change was declined');
        }
      }
      return client.callTool(request);
    },
  };
}

const TOOL_RESULT_CHAR_LIMIT = 16_000;

export function limitToolResult(result: string): string {
  if (result.length <= TOOL_RESULT_CHAR_LIMIT) {
    return result;
  }
  const notice = '\n[Tool result truncated. Ask for a narrower query if you need more data.]';
  return result.slice(0, TOOL_RESULT_CHAR_LIMIT - notice.length) + notice;
}

/**
 * Normalizes tool call arguments returned by the LLM.
 *
 * The LLM occasionally double-serializes object/array values — passing them as
 * JSON strings instead of actual objects. For example, the `dashboard` field in
 * `update_dashboard` may arrive as the string `"{\"title\":\"...\",\"panels\":[]}"`.
 * Go backends expect a real object and fail to unmarshal the string with:
 *   "cannot unmarshal string into Go struct field … of type map[string]interface{}"
 *
 * This function walks the top-level fields and, for any string value that looks
 * like a JSON object or array, attempts to parse it back into a native value.
 */
export function normalizeToolArgs(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(args).map(([key, value]) => {
      if (typeof value === 'string' && (value.trimStart().startsWith('{') || value.trimStart().startsWith('['))) {
        try {
          return [key, JSON.parse(value)];
        } catch {
          // Not valid JSON — leave the value as-is
        }
      }
      return [key, value];
    })
  );
}
