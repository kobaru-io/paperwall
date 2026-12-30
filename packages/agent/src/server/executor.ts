import { AgentEvent } from '@a2a-js/sdk/server';
import type {
  AgentExecutor,
  RequestContext,
  ExecutionEventBus,
} from '@a2a-js/sdk/server';
import { Role, TaskState } from '@a2a-js/sdk';
import type { Message, Part, Task } from '@a2a-js/sdk';
import { orchestrateFetch } from './request-orchestrator.js';

export interface PaperwallExecutorOptions {
  readonly authTtl: number;
  /** The only network to pay on. Undefined means automatic. */
  readonly network?: string;
}

export class PaperwallExecutor implements AgentExecutor {
  private readonly authTtl: number;
  private readonly network: string | undefined;

  constructor(options: PaperwallExecutorOptions) {
    this.authTtl = options.authTtl;
    this.network = options.network;
  }

  async execute(
    context: RequestContext,
    eventBus: ExecutionEventBus,
  ): Promise<void> {
    const params = extractParams(context.userMessage);

    if (!params.url) {
      this.publishTask(
        context,
        eventBus,
        TaskState.TASK_STATE_FAILED,
        agentMessage([textPart('Error: url parameter is required')]),
      );
      return;
    }

    try {
      const result = await orchestrateFetch({
        url: params.url,
        maxPrice: params.maxPrice,
        agentId: params.agentId,
        network: this.network,
        requestSource: 'a2a-rpc',
        authTtl: this.authTtl,
      });

      const responseData = result.ok
        ? {
            ok: true,
            url: params.url,
            content: result.content,
            contentType: result.contentType,
            payment: result.payment,
            receipt: result.receipt,
          }
        : {
            ok: false,
            url: params.url,
            error: result.error,
            message: result.message,
            receipt: result.receipt,
          };

      const responseMsg = agentMessage([
        dataPart(responseData),
        textPart(
          result.ok
            ? `Successfully fetched ${params.url}${result.payment ? ` (paid ${result.payment.amountFormatted} USDC)` : ' (free)'}`
            : `Failed to fetch ${params.url}: ${result.message}`,
        ),
      ]);

      this.publishTask(
        context,
        eventBus,
        TaskState.TASK_STATE_COMPLETED,
        responseMsg,
      );
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : String(error);
      this.publishTask(
        context,
        eventBus,
        TaskState.TASK_STATE_FAILED,
        agentMessage([textPart(`Internal error: ${message}`)]),
      );
    }
  }

  // -- Internal Helpers ---

  private publishTask(
    context: RequestContext,
    eventBus: ExecutionEventBus,
    state: TaskState,
    responseMsg: Message,
  ): void {
    const task: Task = {
      id: context.taskId,
      contextId: context.contextId,
      status: {
        state,
        message: responseMsg,
        timestamp: new Date().toISOString(),
      },
      artifacts: [],
      history: [responseMsg],
      metadata: undefined,
    };
    eventBus.publish(AgentEvent.task(task));
    eventBus.finished();
  }

  async cancelTask(
    _taskId: string,
    eventBus: ExecutionEventBus,
  ): Promise<void> {
    eventBus.finished();
  }
}

function extractParams(message: Message): {
  url: string | null;
  maxPrice: string | undefined;
  agentId: string | null;
} {
  // Try data part first (structured input)
  for (const part of message.parts) {
    const content = part.content;
    if (
      content?.$case === 'data' &&
      content.value != null &&
      typeof content.value === 'object'
    ) {
      const data = content.value as Record<string, unknown>;
      return {
        url: typeof data['url'] === 'string' ? data['url'] : null,
        maxPrice:
          typeof data['maxPrice'] === 'string'
            ? data['maxPrice']
            : undefined,
        agentId:
          typeof data['agentId'] === 'string' ? data['agentId'] : null,
      };
    }
  }

  // Fallback: extract URL from text part
  for (const part of message.parts) {
    if (part.content?.$case === 'text') {
      const urlMatch = part.content.value.match(/https?:\/\/[^\s]+/);
      if (urlMatch) {
        return { url: urlMatch[0], maxPrice: undefined, agentId: null };
      }
    }
  }

  return { url: null, maxPrice: undefined, agentId: null };
}

// v0.3 clients never saw contextId/taskId on agent messages; the compat
// layer omits empty strings, so leave them empty to keep that shape.
function agentMessage(parts: Part[]): Message {
  return {
    messageId: crypto.randomUUID(),
    contextId: '',
    taskId: '',
    role: Role.ROLE_AGENT,
    parts,
    metadata: undefined,
    extensions: [],
    referenceTaskIds: [],
  };
}

function textPart(text: string): Part {
  return {
    content: { $case: 'text', value: text },
    metadata: undefined,
    filename: '',
    mediaType: '',
  };
}

function dataPart(data: Record<string, unknown>): Part {
  return {
    content: { $case: 'data', value: data },
    metadata: undefined,
    filename: '',
    mediaType: '',
  };
}
