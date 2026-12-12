import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../request-orchestrator.js', () => ({
  orchestrateFetch: vi.fn(),
}));

import { PaperwallExecutor } from '../executor.js';
import { orchestrateFetch } from '../request-orchestrator.js';
import type { RequestContext, ExecutionEventBus, AgentExecutionEvent } from '@a2a-js/sdk/server';
import { Role, TaskState } from '@a2a-js/sdk';
import type { Message, Part, Task } from '@a2a-js/sdk';

const mockOrchestrate = vi.mocked(orchestrateFetch);

function createMockEventBus(): ExecutionEventBus & {
  published: AgentExecutionEvent[];
  didFinish: boolean;
} {
  const published: AgentExecutionEvent[] = [];
  return {
    published,
    didFinish: false,
    publish(event: AgentExecutionEvent) {
      published.push(event);
    },
    finished() {
      (this as { didFinish: boolean }).didFinish = true;
    },
  } as ExecutionEventBus & { published: AgentExecutionEvent[]; didFinish: boolean };
}

function userMessage(messageId: string, parts: Part[]): Message {
  return {
    messageId,
    contextId: '',
    taskId: '',
    role: Role.ROLE_USER,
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

function createContext(message: Message): RequestContext {
  return {
    taskId: 'task-1',
    contextId: 'ctx-1',
    userMessage: message,
  } as RequestContext;
}

function getTask(bus: { published: AgentExecutionEvent[] }): Task {
  const event = bus.published[0]!;
  if (event.kind !== 'task') throw new Error(`expected task event, got ${event.kind}`);
  return event.data;
}

function getTaskMessage(bus: { published: AgentExecutionEvent[] }): Message {
  return getTask(bus).history.at(-1)!;
}

describe('PaperwallExecutor', () => {
  const executor = new PaperwallExecutor({ authTtl: 300 });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('publishes error when url is missing', async () => {
    const message = userMessage('msg-1', [textPart('hello')]);
    const ctx = createContext(message);
    const bus = createMockEventBus();

    await executor.execute(ctx, bus);

    expect(bus.published).toHaveLength(1);
    const msg = getTaskMessage(bus);
    expect(msg.role).toBe(Role.ROLE_AGENT);
    expect(msg.parts[0]?.content).toEqual({
      $case: 'text',
      value: expect.stringContaining('url parameter is required'),
    });
    expect(getTask(bus).status?.state).toBe(TaskState.TASK_STATE_FAILED);
    expect(bus.didFinish).toBe(true);
  });

  it('extracts url from data part and calls orchestrateFetch', async () => {
    mockOrchestrate.mockResolvedValueOnce({
      ok: true,
      content: '<html>content</html>',
      contentType: 'text/html',
      payment: null,
      receipt: {
        id: 'r-1',
        timestamp: '2026-02-11T00:00:00Z',
        ap2Stage: 'intent',
        url: 'https://example.com',
        agentId: 'a1',
        authorization: {
          perRequestLimit: null,
          dailyLimit: null,
          totalLimit: null,
          dailySpent: '0',
          totalSpent: '0',
          requestedAmount: '0',
          authorizedAt: '2026-02-11T00:00:00Z',
          expiresAt: null,
        },
        settlement: null,
        decline: null,
        verification: null,
        riskSignals: {
          requestSource: 'a2a-rpc',
          timestamp: '2026-02-11T00:00:00Z',
          agentFirstSeen: null,
          agentRequestCount: 0,
        },
      },
    });

    const message = userMessage('msg-2', [
      dataPart({
        url: 'https://example.com',
        maxPrice: '0.10',
        agentId: 'a1',
      }),
    ]);
    const ctx = createContext(message);
    const bus = createMockEventBus();

    await executor.execute(ctx, bus);

    expect(mockOrchestrate).toHaveBeenCalledWith({
      url: 'https://example.com',
      maxPrice: '0.10',
      agentId: 'a1',
      requestSource: 'a2a-rpc',
      authTtl: 300,
    });
    expect(bus.published).toHaveLength(1);
    const task = getTask(bus);
    expect(task.id).toBe('task-1');
    expect(task.contextId).toBe('ctx-1');
    expect(task.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
    const msg = getTaskMessage(bus);
    expect(msg.parts[0]?.content).toEqual({
      $case: 'data',
      value: expect.objectContaining({ ok: true, url: 'https://example.com' }),
    });
    expect(msg.parts[1]?.content).toEqual({
      $case: 'text',
      value: 'Successfully fetched https://example.com (free)',
    });
    expect(bus.didFinish).toBe(true);
  });

  it('extracts url from text part as fallback', async () => {
    mockOrchestrate.mockResolvedValueOnce({
      ok: true,
      content: 'content',
      contentType: 'text/plain',
      payment: null,
      receipt: {
        id: 'r-2',
        timestamp: '2026-02-11T00:00:00Z',
        ap2Stage: 'intent',
        url: 'https://example.com/article',
        agentId: null,
        authorization: {
          perRequestLimit: null,
          dailyLimit: null,
          totalLimit: null,
          dailySpent: '0',
          totalSpent: '0',
          requestedAmount: '0',
          authorizedAt: '2026-02-11T00:00:00Z',
          expiresAt: null,
        },
        settlement: null,
        decline: null,
        verification: null,
        riskSignals: {
          requestSource: 'a2a-rpc',
          timestamp: '2026-02-11T00:00:00Z',
          agentFirstSeen: null,
          agentRequestCount: 0,
        },
      },
    });

    const message = userMessage('msg-3', [
      textPart('fetch https://example.com/article please'),
    ]);
    const ctx = createContext(message);
    const bus = createMockEventBus();

    await executor.execute(ctx, bus);

    expect(mockOrchestrate).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example.com/article' }),
    );
    expect(bus.didFinish).toBe(true);
  });

  it('handles orchestrateFetch throwing an error', async () => {
    mockOrchestrate.mockRejectedValueOnce(new Error('network failure'));

    const message = userMessage('msg-4', [
      dataPart({ url: 'https://example.com' }),
    ]);
    const ctx = createContext(message);
    const bus = createMockEventBus();

    await executor.execute(ctx, bus);

    expect(bus.published).toHaveLength(1);
    const msg = getTaskMessage(bus);
    expect(msg.parts[0]?.content).toEqual({
      $case: 'text',
      value: expect.stringContaining('network failure'),
    });
    expect(getTask(bus).status?.state).toBe(TaskState.TASK_STATE_FAILED);
    expect(bus.didFinish).toBe(true);
  });

  it('cancelTask calls finished on event bus', async () => {
    const bus = createMockEventBus();
    await executor.cancelTask('task-1', bus);
    expect(bus.didFinish).toBe(true);
  });
});
