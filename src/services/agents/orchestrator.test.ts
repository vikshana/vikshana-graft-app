import { runOrchestration, sanitisePlan, buildConversationDigest, inferDataCategoriesForDashboard } from './orchestrator';
import * as planner from './planner';
import * as specialist from './specialist';
import * as dashboardAgentModule from './dashboardAgent';
import * as synthesiser from './synthesiser';
import * as llmServiceModule from '../llm';
import type { AgentPlan, SpecialistResult, OrchestrationUpdate } from './types';
import type { Message } from '../../types/llm.types';

// Mock @grafana/llm to avoid ESM issues with pkce-challenge transitive dep
jest.mock('@grafana/llm', () => ({
    llm: {
        chatCompletions: jest.fn(),
        Model: { BASE: 'base', LARGE: 'large' },
    },
    mcp: {
        useMCPClient: jest.fn().mockReturnValue({ enabled: false, client: null }),
        convertToolsToOpenAI: jest.fn().mockReturnValue([]),
    },
}));

jest.mock('./planner');
jest.mock('./specialist');
jest.mock('./dashboardAgent');
jest.mock('./synthesiser');
jest.mock('../llm');

const mockRunPlanner = planner.runPlanner as jest.Mock;
const mockRunSpecialist = specialist.runSpecialist as jest.Mock;
const mockRunDashboardAgent = dashboardAgentModule.runDashboardAgent as jest.Mock;
const mockRunSynthesiser = synthesiser.runSynthesiser as jest.Mock;
const mockLlmServiceChat = (llmServiceModule.llmService as any).chat as jest.Mock;

const userMsg: Message = { role: 'user', content: 'build a dashboard' };

const simplePlan: AgentPlan = {
    intent: 'read',
    complexity: 'simple',
    reasoning: 'Single query.',
    steps: [{ id: 'step_1', description: 'Query metrics', toolCategories: ['prometheus'], dependsOn: [] }],
};

const complexPlan: AgentPlan = {
    intent: 'build',
    complexity: 'complex',
    reasoning: 'Needs data then dashboard.',
    steps: [
        { id: 'step_1', description: 'Fetch Prometheus', toolCategories: ['prometheus'], dependsOn: [] },
        { id: 'step_2', description: 'Fetch Loki', toolCategories: ['loki'], dependsOn: [] },
        { id: 'step_3', description: 'Build dashboard', toolCategories: ['dashboards'], dependsOn: ['step_1', 'step_2'] },
    ],
};

const successResult = (stepId: string): SpecialistResult => ({
    stepId,
    status: 'success',
    summary: `${stepId} done.`,
    toolExecutions: [],
});

describe('runOrchestration', () => {
    let onUpdate: jest.Mock<void, [OrchestrationUpdate]>;

    beforeEach(() => {
        jest.clearAllMocks();
        onUpdate = jest.fn();
        mockRunSynthesiser.mockResolvedValue('Final synthesised response.');
        mockLlmServiceChat.mockResolvedValue('Simple response.');
        mockRunDashboardAgent.mockResolvedValue(successResult('step_3'));
    });

    describe('simple path', () => {
        it('delegates to llmService.chat when plan is simple', async () => {
            mockRunPlanner.mockResolvedValue(simplePlan);

            const result = await runOrchestration(
                [userMsg], '', [], null, 'standard', 10,
                new AbortController().signal, undefined, onUpdate
            );

            expect(mockLlmServiceChat).toHaveBeenCalled();
            expect(mockRunSpecialist).not.toHaveBeenCalled();
            expect(mockRunSynthesiser).not.toHaveBeenCalled();
            expect(result).toBe('Simple response.');
        });

        it('keeps dashboard searches on the read-only tool path', async () => {
            mockRunPlanner.mockResolvedValue({
                intent: 'read',
                complexity: 'simple',
                reasoning: 'Search existing dashboards.',
                steps: [{ id: 'step_1', description: 'Search dashboards', toolCategories: ['dashboards'], dependsOn: [] }],
            });
            const tools = [
                { type: 'function', function: { name: 'search_dashboards' } },
                { type: 'function', function: { name: 'update_dashboard' } },
                { type: 'function', function: { name: 'create_folder' } },
            ];

            await runOrchestration(
                [userMsg], '', tools, {}, 'standard', 10,
                new AbortController().signal, undefined, onUpdate
            );

            expect(mockRunDashboardAgent).not.toHaveBeenCalled();
            expect(mockRunSpecialist).not.toHaveBeenCalled();
            expect(mockLlmServiceChat.mock.calls[0][6].map((tool: any) => tool.function.name)).toEqual(['search_dashboards']);
        });

        it('emits plan update before delegating', async () => {
            mockRunPlanner.mockResolvedValue(simplePlan);

            await runOrchestration(
                [userMsg], '', [], null, 'standard', 10,
                new AbortController().signal, undefined, onUpdate
            );

            expect(onUpdate).toHaveBeenCalledWith(
                expect.objectContaining({ type: 'plan', plan: simplePlan })
            );
        });

        it('emits step_start with step description before llmService.chat', async () => {
            mockRunPlanner.mockResolvedValue(simplePlan);

            await runOrchestration(
                [userMsg], '', [], null, 'standard', 10,
                new AbortController().signal, undefined, onUpdate
            );

            expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({
                type: 'step_start',
                stepId: simplePlan.steps[0].id,
                stepDescription: simplePlan.steps[0].description,
            }));
        });

        it('emits final event with the result after llmService.chat resolves', async () => {
            mockRunPlanner.mockResolvedValue(simplePlan);

            await runOrchestration(
                [userMsg], '', [], null, 'standard', 10,
                new AbortController().signal, undefined, onUpdate
            );

            expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({
                type: 'final',
                content: 'Simple response.',
            }));
        });

        it('step_start is emitted before final', async () => {
            mockRunPlanner.mockResolvedValue(simplePlan);

            const updateOrder: string[] = [];
            onUpdate.mockImplementation((u: any) => updateOrder.push(u.type));

            await runOrchestration(
                [userMsg], '', [], null, 'standard', 10,
                new AbortController().signal, undefined, onUpdate
            );

            const stepStartIdx = updateOrder.indexOf('step_start');
            const finalIdx = updateOrder.indexOf('final');
            expect(stepStartIdx).toBeGreaterThanOrEqual(0);
            expect(finalIdx).toBeGreaterThan(stepStartIdx);
        });
    });

    describe('complex path', () => {
        it('turns a dashboard build plan into an unsaved draft in read-only chat', async () => {
            mockRunPlanner.mockResolvedValue(complexPlan);
            mockRunSpecialist.mockImplementation(async (step) => successResult(step.id));
            await runOrchestration(
                [userMsg], '', [], {}, 'standard', 10,
                new AbortController().signal, undefined, onUpdate, false, true,
            );

            expect(mockRunDashboardAgent).not.toHaveBeenCalled();
            expect(mockRunSynthesiser).toHaveBeenCalledWith(
                expect.stringContaining('Prepare an unsaved dashboard draft'), expect.any(Array), 'standard', false, expect.any(AbortSignal),
            );
        });
        it('routes data steps to runSpecialist and dashboard step to runDashboardAgent', async () => {
            mockRunPlanner.mockResolvedValue(complexPlan);
            mockRunSpecialist
                .mockResolvedValueOnce(successResult('step_1'))
                .mockResolvedValueOnce(successResult('step_2'));
            // mockRunDashboardAgent already set to return successResult('step_3') in beforeEach

            const result = await runOrchestration(
                [userMsg], '', [], {}, 'standard', 10,
                new AbortController().signal, undefined, onUpdate
            );

            expect(mockRunPlanner).toHaveBeenCalledTimes(1);
            expect(mockRunSpecialist).toHaveBeenCalledTimes(2); // step_1 (prometheus) + step_2 (loki)
            expect(mockRunDashboardAgent).toHaveBeenCalledTimes(1); // step_3 (dashboards)
            expect(mockRunSynthesiser).toHaveBeenCalledTimes(1);
            expect(result).toBe('Final synthesised response.');
        });

        it('passes collectedFindings to the dashboard agent', async () => {
            const lokiFindings = {
                datasourceUid: 'loki-uid',
                datasourceName: 'Loki',
                labels: { job: ['api'] },
                validatedQueries: [{ description: 'errors', logql: '{job="api"} |= "error"' }],
            };
            mockRunPlanner.mockResolvedValue(complexPlan);
            mockRunSpecialist
                .mockResolvedValueOnce({ ...successResult('step_1'), dataFindings: undefined })
                .mockResolvedValueOnce({ ...successResult('step_2'), dataFindings: { loki: lokiFindings } });

            await runOrchestration(
                [userMsg], '', [], {}, 'standard', 10,
                new AbortController().signal, undefined, onUpdate
            );

            // Dashboard agent should receive the Loki findings from step_2
            expect(mockRunDashboardAgent).toHaveBeenCalledWith(
                expect.anything(),        // step
                expect.anything(),        // userMessage
                expect.anything(),        // context
                expect.objectContaining({ loki: lokiFindings }), // dataFindings
                expect.anything(),        // allTools
                expect.anything(),        // mcpClient
                expect.anything(),        // maxIterations
                expect.anything(),        // signal
                expect.anything(),        // onUpdate
                expect.any(Array),        // preferredCategories
                expect.any(String),       // conversationDigest
                expect.any(String),       // schemaCapabilityHint
                false,
            );
        });

        it('passes 2× maxIterations (capped at 100) to the dashboard agent', async () => {
            mockRunPlanner.mockResolvedValue(complexPlan);
            mockRunSpecialist
                .mockResolvedValueOnce(successResult('step_1'))
                .mockResolvedValueOnce(successResult('step_2'));

            await runOrchestration(
                [userMsg], '', [], {}, 'standard', 20,
                new AbortController().signal, undefined, onUpdate
            );

            // maxIterations = 20, dashboard agent should receive 40
            expect(mockRunDashboardAgent).toHaveBeenCalledWith(
                expect.anything(), expect.anything(), expect.anything(),
                expect.anything(), expect.anything(), expect.anything(),
                40,  // Math.min(20 * 2, 100)
                expect.anything(), expect.anything(),
                expect.any(Array),   // preferredCategories
                expect.any(String),  // conversationDigest
                expect.any(String),  // schemaCapabilityHint
                false,
            );
        });

        it('caps dashboard agent iterations at 100', async () => {
            mockRunPlanner.mockResolvedValue(complexPlan);
            mockRunSpecialist
                .mockResolvedValueOnce(successResult('step_1'))
                .mockResolvedValueOnce(successResult('step_2'));

            await runOrchestration(
                [userMsg], '', [], {}, 'standard', 80,
                new AbortController().signal, undefined, onUpdate
            );

            // maxIterations = 80, 80*2=160, capped at 100
            expect(mockRunDashboardAgent).toHaveBeenCalledWith(
                expect.anything(), expect.anything(), expect.anything(),
                expect.anything(), expect.anything(), expect.anything(),
                100,  // Math.min(80 * 2, 100)
                expect.anything(), expect.anything(),
                expect.any(Array),   // preferredCategories
                expect.any(String),  // conversationDigest
                expect.any(String),  // schemaCapabilityHint
                false,
            );
        });

        it('runs steps with no dependsOn in parallel (same wave)', async () => {
            mockRunPlanner.mockResolvedValue(complexPlan);

            const callOrder: string[] = [];
            mockRunSpecialist.mockImplementation(async (step: any) => {
                callOrder.push(`start:${step.id}`);
                await Promise.resolve(); // yield to microtask queue
                callOrder.push(`end:${step.id}`);
                return successResult(step.id);
            });

            await runOrchestration(
                [userMsg], '', [], {}, 'standard', 10,
                new AbortController().signal, undefined, onUpdate
            );

            // step_1 and step_2 should both start before either ends (parallel)
            const start1 = callOrder.indexOf('start:step_1');
            const start2 = callOrder.indexOf('start:step_2');
            const end1 = callOrder.indexOf('end:step_1');
            const end2 = callOrder.indexOf('end:step_2');

            expect(start1).toBeLessThan(end2);
            expect(start2).toBeLessThan(end1);
        });

        it('runs step_3 (dashboard) only after step_1 and step_2 complete', async () => {
            mockRunPlanner.mockResolvedValue(complexPlan);

            const completedBeforeStep3: string[] = [];
            mockRunSpecialist.mockImplementation(async (step: any) => {
                const result = successResult(step.id);
                completedBeforeStep3.push(step.id);
                return result;
            });
            mockRunDashboardAgent.mockImplementation(async (step: any) => {
                // At this point, step_1 and step_2 should already be done
                expect(completedBeforeStep3).toContain('step_1');
                expect(completedBeforeStep3).toContain('step_2');
                return successResult(step.id);
            });

            await runOrchestration(
                [userMsg], '', [], {}, 'standard', 10,
                new AbortController().signal, undefined, onUpdate
            );
        });

        it('emits step_start and step_done updates for each step', async () => {
            mockRunPlanner.mockResolvedValue({
                intent: 'build',
                complexity: 'complex',
                reasoning: 'test',
                steps: [{ id: 'step_1', description: 'Fetch', toolCategories: ['prometheus'], dependsOn: [] }],
            });
            mockRunSpecialist.mockResolvedValue(successResult('step_1'));

            await runOrchestration(
                [userMsg], '', [], {}, 'standard', 10,
                new AbortController().signal, undefined, onUpdate
            );

            expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ type: 'step_start', stepId: 'step_1' }));
            expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ type: 'step_done', stepId: 'step_1' }));
        });

        it('step_done carries error from a failed step so the UI can display it', async () => {
            mockRunPlanner.mockResolvedValue({
                intent: 'build',
                complexity: 'complex',
                reasoning: 'test',
                steps: [{ id: 'step_1', description: 'Fetch', toolCategories: ['loki'], dependsOn: [] }],
            });
            const failResult: SpecialistResult = {
                stepId: 'step_1', status: 'error', summary: 'Failed.', error: '400 Bad Request: json_schema not supported', toolExecutions: [],
            };
            mockRunSpecialist.mockResolvedValue(failResult);

            await runOrchestration(
                [userMsg], '', [], {}, 'standard', 10,
                new AbortController().signal, undefined, onUpdate
            );

            expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({
                type: 'step_done',
                stepId: 'step_1',
                error: '400 Bad Request: json_schema not supported',
            }));
        });

        it('emits final update with synthesiser content', async () => {
            mockRunPlanner.mockResolvedValue({
                intent: 'build',
                complexity: 'complex',
                reasoning: 'test',
                steps: [{ id: 'step_1', description: 'Fetch', toolCategories: ['prometheus'], dependsOn: [] }],
            });
            mockRunSpecialist.mockResolvedValue(successResult('step_1'));

            await runOrchestration(
                [userMsg], '', [], {}, 'standard', 10,
                new AbortController().signal, undefined, onUpdate
            );

            expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({
                type: 'final',
                content: 'Final synthesised response.',
            }));
        });

        it('continues when one specialist fails (does not throw)', async () => {
            mockRunPlanner.mockResolvedValue({
                intent: 'build',
                complexity: 'complex',
                reasoning: 'test',
                steps: [
                    { id: 'step_1', description: 'Fetch metrics', toolCategories: ['prometheus'], dependsOn: [] },
                    { id: 'step_2', description: 'Fetch logs', toolCategories: ['loki'], dependsOn: [] },
                ],
            });

            const failResult: SpecialistResult = {
                stepId: 'step_1', status: 'error', summary: 'Failed.', error: 'timeout', toolExecutions: [],
            };
            mockRunSpecialist
                .mockResolvedValueOnce(failResult)
                .mockResolvedValueOnce(successResult('step_2'));

            const result = await runOrchestration(
                [userMsg], '', [], {}, 'standard', 10,
                new AbortController().signal, undefined, onUpdate
            );

            expect(mockRunSynthesiser).toHaveBeenCalledWith(
                expect.anything(),
                expect.arrayContaining([
                    expect.objectContaining({ stepId: 'step_1', status: 'error' }),
                    expect.objectContaining({ stepId: 'step_2', status: 'success' }),
                ]),
                expect.anything(), false, expect.any(AbortSignal)
            );
            expect(result).toBe('Final synthesised response.');
        });

        it('throws when AbortSignal is aborted before wave execution', async () => {
            const controller = new AbortController();
            mockRunPlanner.mockImplementation(async () => {
                controller.abort();
                return complexPlan;
            });

            await expect(
                runOrchestration(
                    [userMsg], '', [], {}, 'standard', 10,
                    controller.signal, undefined, onUpdate
                )
            ).rejects.toThrow('Aborted');
        });
    });
});

// ─── sanitisePlan unit tests ────────────────────────────────────────────────

describe('sanitisePlan (Fix 1: code-enforced plan gate)', () => {
    const makeStep = (id: string, cats: string[], deps: string[] = []) => ({
        id,
        description: `Step ${id}`,
        toolCategories: cats as any,
        dependsOn: deps,
    });

    it('returns plan unchanged when no steps mix loki and dashboards', () => {
        const plan = {
            intent: 'build' as const,
            complexity: 'complex' as const,
            reasoning: 'test',
            steps: [
                makeStep('step_1', ['loki']),
                makeStep('step_2', ['dashboards'], ['step_1']),
            ],
        };
        const result = sanitisePlan(plan);
        expect(result.steps).toHaveLength(2);
        expect(result).toBe(plan); // same reference — no copy made
    });

    it('splits a mixed ["loki", "dashboards"] step into two', () => {
        const plan = {
            intent: 'build' as const,
            complexity: 'complex' as const,
            reasoning: 'test',
            steps: [makeStep('step_1', ['loki', 'dashboards'])],
        };
        const result = sanitisePlan(plan);

        expect(result.steps).toHaveLength(2);
        expect(result.steps[0].id).toBe('step_1');
        expect(result.steps[0].toolCategories).toEqual(['loki']);
        expect(result.steps[0].dependsOn).toEqual([]);

        expect(result.steps[1].id).toBe('step_1_dashboard');
        expect(result.steps[1].toolCategories).toEqual(['dashboards']);
        expect(result.steps[1].dependsOn).toContain('step_1');
    });

    it('preserves original dependsOn on the data step after split', () => {
        const plan = {
            intent: 'build' as const,
            complexity: 'complex' as const,
            reasoning: 'test',
            steps: [
                makeStep('step_0', ['datasources']),
                makeStep('step_1', ['prometheus', 'dashboards'], ['step_0']),
            ],
        };
        const result = sanitisePlan(plan);
        const dataStep = result.steps.find(s => s.id === 'step_1')!;
        expect(dataStep.dependsOn).toContain('step_0');
        // Does NOT contain step_1_dashboard (only upstream deps)
        expect(dataStep.dependsOn).not.toContain('step_1_dashboard');

        const dashStep = result.steps.find(s => s.id === 'step_1_dashboard')!;
        expect(dashStep.dependsOn).toContain('step_0');
        expect(dashStep.dependsOn).toContain('step_1');
    });

    it('forces complexity to complex after splitting a simple plan', () => {
        const plan = {
            intent: 'build' as const,
            complexity: 'simple' as const,
            reasoning: 'test',
            steps: [makeStep('step_1', ['loki', 'dashboards'])],
        };
        const result = sanitisePlan(plan);
        expect(result.complexity).toBe('complex');
    });

    it('handles multiple mixed steps in the same plan', () => {
        const plan = {
            intent: 'build' as const,
            complexity: 'complex' as const,
            reasoning: 'test',
            steps: [
                makeStep('step_1', ['loki', 'dashboards']),
                makeStep('step_2', ['prometheus', 'dashboards']),
            ],
        };
        const result = sanitisePlan(plan);
        expect(result.steps).toHaveLength(4);
        expect(result.steps.map(s => s.id)).toEqual([
            'step_1', 'step_1_dashboard', 'step_2', 'step_2_dashboard',
        ]);
    });

    it('sanitised plan is executed correctly through runOrchestration', async () => {
        // The planner emits a mixed step — sanitiser should split it before execution
        const mixedPlan: AgentPlan = {
            intent: 'build',
            complexity: 'complex',
            reasoning: 'Mixed step test',
            steps: [{ id: 'step_1', description: 'Fetch Loki and build dashboard', toolCategories: ['loki', 'dashboards'] as any, dependsOn: [] }],
        };

        const mockRunPlanner = planner.runPlanner as jest.Mock;
        const mockRunSpecialist = specialist.runSpecialist as jest.Mock;
        const mockRunDashboardAgent = dashboardAgentModule.runDashboardAgent as jest.Mock;
        const mockRunSynthesiser = synthesiser.runSynthesiser as jest.Mock;

        mockRunPlanner.mockResolvedValue(mixedPlan);
        mockRunSpecialist.mockResolvedValue(successResult('step_1'));
        mockRunDashboardAgent.mockResolvedValue(successResult('step_1_dashboard'));
        mockRunSynthesiser.mockResolvedValue('Final answer.');

        const onUpdate = jest.fn();
        await runOrchestration(
            [{ role: 'user', content: 'build dashboard' }],
            '', [], {}, 'standard', 10,
            new AbortController().signal, undefined, onUpdate
        );

        // Specialist should have been called for the data step (loki only)
        expect(mockRunSpecialist).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'step_1', toolCategories: ['loki'] }),
            expect.anything(), expect.anything(), expect.anything(),
            expect.anything(), expect.anything(), expect.anything(), expect.anything(), false
        );

        // Dashboard agent should have been called for the split dashboard step
        expect(mockRunDashboardAgent).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'step_1_dashboard', toolCategories: ['dashboards'] }),
            expect.anything(), expect.anything(), expect.anything(),
            expect.anything(), expect.anything(), expect.anything(),
            expect.anything(), expect.anything(),
            expect.any(Array),   // preferredCategories
            expect.any(String),  // conversationDigest
            expect.any(String),  // schemaCapabilityHint
            false,
        );
    });
});

// ─── sanitisePlan: auto-injection of data steps (Part B) ─────────────────────

describe('sanitisePlan — data step injection for lone dashboard steps', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockRunSynthesiser.mockResolvedValue('Final synthesised response.');
        mockLlmServiceChat.mockResolvedValue('Simple response.');
    });

    const makeStep = (id: string, cats: string[], deps: string[] = [], description?: string) => ({
        id,
        description: description ?? `Step ${id}`,
        toolCategories: cats as any,
        dependsOn: deps,
    });

    const lonePlan = (description: string): AgentPlan => ({
        intent: 'build',
        complexity: 'simple',
        reasoning: 'lone dashboard',
        steps: [makeStep('step_1', ['dashboards'], [], description)],
    });

    it('does not inject query data steps for a dashboard search', () => {
        const plan = {
            ...lonePlan('Find VictoriaMetrics dashboards'),
            intent: 'read' as const,
        };

        const result = sanitisePlan(plan, ['loki', 'prometheus', 'dashboards']);

        expect(result).toBe(plan);
        expect(result.steps).toHaveLength(1);
    });

    it('injects a loki data step before a lone logs dashboard step', () => {
        const result = sanitisePlan(lonePlan('Build a logs dashboard for the service'), ['loki', 'prometheus', 'dashboards']);

        expect(result.steps).toHaveLength(2);
        const dataStep = result.steps.find(s => s.id === 'step_1_data')!;
        expect(dataStep).toBeDefined();
        expect(dataStep.toolCategories).toEqual(['loki']);
        expect(dataStep.dependsOn).toEqual([]);

        const dashStep = result.steps.find(s => s.id === 'step_1')!;
        expect(dashStep.toolCategories).toEqual(['dashboards']);
        expect(dashStep.dependsOn).toContain('step_1_data');
    });

    it('injects a prometheus data step before a lone metrics dashboard step', () => {
        const result = sanitisePlan(lonePlan('Build a CPU and latency metrics dashboard'), ['loki', 'prometheus', 'dashboards']);

        const dataStep = result.steps.find(s => s.id === 'step_1_data')!;
        expect(dataStep.toolCategories).toEqual(['prometheus']);
    });

    it('injects two separate data steps (one per category) when the request is ambiguous', () => {
        const result = sanitisePlan(lonePlan('Build a monitoring dashboard'), ['loki', 'prometheus', 'dashboards']);

        // Ambiguous → two separate steps, one per category (each produces its own schema)
        const lokiStep = result.steps.find(s => s.id === 'step_1_data_loki')!;
        const promStep = result.steps.find(s => s.id === 'step_1_data_prometheus')!;
        expect(lokiStep).toBeDefined();
        expect(lokiStep.toolCategories).toEqual(['loki']);
        expect(promStep).toBeDefined();
        expect(promStep.toolCategories).toEqual(['prometheus']);

        // Dashboard step depends on both data steps
        const dashStep = result.steps.find(s => s.id === 'step_1')!;
        expect(dashStep.dependsOn).toContain('step_1_data_loki');
        expect(dashStep.dependsOn).toContain('step_1_data_prometheus');
    });

    it('respects enabled categories when injecting (loki disabled → prometheus only)', () => {
        const result = sanitisePlan(lonePlan('Build a logs dashboard'), ['prometheus', 'dashboards']);

        const dataStep = result.steps.find(s => s.id === 'step_1_data')!;
        // Loki keyword matched but loki not enabled → falls back to enabled query categories
        expect(dataStep.toolCategories).toEqual(['prometheus']);
    });

    it('does NOT inject when no query data categories are enabled', () => {
        const plan = lonePlan('Build a logs dashboard');
        const result = sanitisePlan(plan, ['dashboards', 'datasources']);

        expect(result.steps).toHaveLength(1);
        expect(result.steps[0].id).toBe('step_1');
        expect(result).toBe(plan); // unchanged reference — nothing to inject
    });

    it('does NOT inject when the dashboard step already has a loki ancestor', () => {
        const plan: AgentPlan = {
            intent: 'build',
            complexity: 'complex',
            reasoning: 'already wired',
            steps: [
                makeStep('step_1', ['loki']),
                makeStep('step_2', ['dashboards'], ['step_1'], 'Build a logs dashboard'),
            ],
        };
        const result = sanitisePlan(plan, ['loki', 'prometheus', 'dashboards']);

        expect(result.steps).toHaveLength(2);
        expect(result).toBe(plan); // unchanged reference — no injection
    });

    it('detects a query-data ancestor transitively through a datasources step', () => {
        const plan: AgentPlan = {
            intent: 'build',
            complexity: 'complex',
            reasoning: 'transitive',
            steps: [
                makeStep('step_1', ['prometheus']),
                makeStep('step_2', ['datasources'], ['step_1']),
                makeStep('step_3', ['dashboards'], ['step_2'], 'Build a metrics dashboard'),
            ],
        };
        const result = sanitisePlan(plan, ['loki', 'prometheus', 'dashboards']);

        // step_3 reaches step_1 (prometheus) transitively → no injection
        expect(result.steps.find(s => s.id === 'step_3_data')).toBeUndefined();
        expect(result.steps).toHaveLength(3);
    });

    it('forces complexity to complex after injecting', () => {
        const result = sanitisePlan(lonePlan('Build a logs dashboard'), ['loki', 'dashboards']);
        expect(result.complexity).toBe('complex');
    });

    it('uses requestText (conversation digest) to infer datasource when description is generic', () => {
        const plan = lonePlan('Build the dashboard'); // generic description
        const result = sanitisePlan(plan, ['loki', 'prometheus', 'dashboards'], 'User: find services generating logs\nAssistant: logs come from Loki');

        const dataStep = result.steps.find(s => s.id === 'step_1_data')!;
        expect(dataStep.toolCategories).toEqual(['loki']);
    });

    it('runs the injected data step then dashboard step through runOrchestration', async () => {
        const loneDashboardPlan: AgentPlan = {
            intent: 'build',
            complexity: 'simple',
            reasoning: 'lone dashboard',
            steps: [{ id: 'step_1', description: 'Build a logs dashboard for the service', toolCategories: ['dashboards'] as any, dependsOn: [] }],
        };

        mockRunPlanner.mockResolvedValue(loneDashboardPlan);
        const lokiFindings = {
            datasourceUid: 'loki-uid', datasourceName: 'Loki', labels: {},
            validatedQueries: [{ description: 'all logs', logql: '{service_name="x"}' }],
        };
        mockRunSpecialist.mockResolvedValue({ ...successResult('step_1_data'), dataFindings: { loki: lokiFindings } });
        mockRunDashboardAgent.mockResolvedValue(successResult('step_1'));
        mockRunSynthesiser.mockResolvedValue('Done.');

        const onUpdate = jest.fn();
        await runOrchestration(
            [{ role: 'user', content: 'build a logs dashboard' }],
            '', [], {}, 'standard', 10,
            new AbortController().signal, undefined, onUpdate
        );

        // Specialist runs for the injected loki data step
        expect(mockRunSpecialist).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'step_1_data', toolCategories: ['loki'] }),
            expect.anything(), expect.anything(), expect.anything(),
            expect.anything(), expect.anything(), expect.anything(), expect.anything(), false
        );

        // Dashboard agent receives the loki findings produced by the injected step,
        // plus the inferred preferredCategories and conversation digest
        expect(mockRunDashboardAgent).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'step_1', toolCategories: ['dashboards'] }),
            expect.anything(),
            expect.anything(),
            expect.objectContaining({ loki: lokiFindings }),
            expect.anything(), expect.anything(), expect.anything(),
            expect.anything(), expect.anything(),
            expect.any(Array),   // preferredCategories
            expect.any(String),  // conversationDigest
            expect.any(String),  // schemaCapabilityHint
            false,
        );
    });

    it('passes prometheus hint to dashboard agent when conversation is metrics-focused', async () => {
        const metricsConvPlan: AgentPlan = {
            intent: 'build',
            complexity: 'complex',
            reasoning: 'data then dashboard',
            steps: [
                { id: 'step_1', description: 'Query Prometheus metrics', toolCategories: ['prometheus'], dependsOn: [] },
                { id: 'step_2', description: 'Create a metrics monitoring dashboard', toolCategories: ['dashboards'], dependsOn: ['step_1'] },
            ],
        };

        mockRunPlanner.mockResolvedValue(metricsConvPlan);
        // Prometheus step returns datasource-only findings (no validated queries — Fix A1)
        const promDatasourceOnlyFindings = {
            prometheus: { datasourceUid: 'prom-uid-99', datasourceName: 'Prometheus', validatedQueries: [] },
        };
        mockRunSpecialist.mockResolvedValue({ ...successResult('step_1'), dataFindings: promDatasourceOnlyFindings });
        mockRunDashboardAgent.mockResolvedValue(successResult('step_2'));
        mockRunSynthesiser.mockResolvedValue('Done.');

        const messages = [
            { role: 'user', content: 'Which services generate metrics?' },
            { role: 'assistant', content: 'graft-plugin-frontend, opentelemetry-collector, otelcol-contrib send metrics to Prometheus.' },
            { role: 'user', content: 'Can you create a dashboard to monitor it?' },
        ] as Message[];

        await runOrchestration(
            messages, '', [], {}, 'standard', 10,
            new AbortController().signal, undefined, jest.fn()
        );

        const dashboardCall = mockRunDashboardAgent.mock.calls[0];
        const preferredCategories: string[] = dashboardCall[9];
        const digest: string = dashboardCall[10];

        // The hint should resolve to prometheus (step description contains "metrics")
        expect(preferredCategories).toContain('prometheus');
        expect(preferredCategories).not.toContain('loki');

        // The digest should contain context from prior turns (not the current request)
        expect(digest).toContain('graft-plugin-frontend');
    });
});

// ─── buildConversationDigest (Part A) ────────────────────────────────────────

describe('buildConversationDigest', () => {
    it('returns empty string when there is only the current user message', () => {
        expect(buildConversationDigest([{ role: 'user', content: 'build a dashboard' }])).toBe('');
    });

    it('excludes the final user message (the request being planned)', () => {
        const digest = buildConversationDigest([
            { role: 'user', content: 'what services generate logs?' },
            { role: 'assistant', content: 'The logs come from Loki under unknown_service.' },
            { role: 'user', content: 'build a dashboard for it' },
        ]);
        expect(digest).toContain('User: what services generate logs?');
        expect(digest).toContain('Assistant: The logs come from Loki under unknown_service.');
        expect(digest).not.toContain('build a dashboard for it');
    });

    it('caps the number of turns included', () => {
        const messages: Message[] = [];
        for (let i = 0; i < 20; i++) {
            messages.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: `msg ${i}` });
        }
        messages.push({ role: 'user', content: 'final request' });
        const digest = buildConversationDigest(messages, 4);
        expect(digest.split('\n')).toHaveLength(4);
    });

    it('truncates long turns', () => {
        const long = 'x'.repeat(1000);
        const digest = buildConversationDigest([
            { role: 'assistant', content: long },
            { role: 'user', content: 'go' },
        ], 6, 100);
        expect(digest.length).toBeLessThan(150);
        expect(digest).toContain('…');
    });

    it('skips system messages and empty content', () => {
        const digest = buildConversationDigest([
            { role: 'system', content: 'you are graft' } as any,
            { role: 'user', content: '' },
            { role: 'assistant', content: 'hello' },
            { role: 'user', content: 'next' },
        ]);
        expect(digest).toBe('Assistant: hello');
    });
});

// ─── inferDataCategoriesForDashboard (Part B heuristic) ──────────────────────

describe('inferDataCategoriesForDashboard', () => {
    const all: any[] = ['loki', 'prometheus'];

    it('returns loki for log-related text', () => {
        expect(inferDataCategoriesForDashboard('build a logs dashboard', all)).toEqual(['loki']);
        expect(inferDataCategoriesForDashboard('show log volume by level', all)).toEqual(['loki']);
    });

    it('returns prometheus for metric-related text', () => {
        expect(inferDataCategoriesForDashboard('CPU and memory metrics', all)).toEqual(['prometheus']);
        expect(inferDataCategoriesForDashboard('request rate and latency', all)).toEqual(['prometheus']);
    });

    it('returns both when both are mentioned', () => {
        expect(inferDataCategoriesForDashboard('logs and metrics overview', all)).toEqual(['loki', 'prometheus']);
    });

    it('returns both enabled query categories when text is ambiguous', () => {
        expect(inferDataCategoriesForDashboard('build a monitoring dashboard', all)).toEqual(['loki', 'prometheus']);
    });

    it('returns empty when no query categories are enabled', () => {
        expect(inferDataCategoriesForDashboard('logs dashboard', ['dashboards', 'datasources'] as any)).toEqual([]);
    });

    it('scopes to enabled categories — loki keyword but only prometheus enabled', () => {
        expect(inferDataCategoriesForDashboard('logs dashboard', ['prometheus'] as any)).toEqual(['prometheus']);
    });
});

// ─── extractSchemaCapabilityFromContext ───────────────────────────────────────
// This function is the only mechanism by which V2 schema capability is
// communicated from the context string into the orchestrator. A broken regex
// silently defaults to 'v1', which is safe but means V2 never activates.

describe('extractSchemaCapabilityFromContext — schema capability extraction', () => {
    const userMsg: Message = { role: 'user', content: 'build a dashboard' };

    beforeEach(() => {
        jest.clearAllMocks();
        mockRunPlanner.mockResolvedValue({
            intent: 'build',
            complexity: 'complex',
            reasoning: 'dashboard',
            steps: [{
                id: 'step_1', description: 'Build dashboard',
                toolCategories: ['dashboards'], dependsOn: [],
            }],
        });
        mockRunDashboardAgent.mockResolvedValue({
            stepId: 'step_1', status: 'success', summary: 'done', toolExecutions: [],
        });
        mockRunSynthesiser.mockResolvedValue('done');
    });

    it('passes v2-capable to dashboard agent when context contains "Dashboard schema capability: v2-capable"', async () => {
        const contextWithV2 = 'Grafana version: 12.3.0\nDashboard schema capability: v2-capable\nUser: testuser';

        await runOrchestration(
            [userMsg], contextWithV2, [], {}, 'standard', 10,
            new AbortController().signal, undefined, jest.fn(), true
        );

        expect(mockRunDashboardAgent).toHaveBeenCalledWith(
            expect.anything(), expect.anything(), expect.anything(),
            expect.anything(), expect.anything(), expect.anything(),
            expect.anything(), expect.anything(), expect.anything(),
            expect.any(Array), expect.any(String),
            'v2-capable',
            true,
        );
    });

    it('passes v1 to dashboard agent when context contains "Dashboard schema capability: v1"', async () => {
        const contextWithV1 = 'Grafana version: 11.0.0\nDashboard schema capability: v1\nUser: testuser';

        await runOrchestration(
            [userMsg], contextWithV1, [], {}, 'standard', 10,
            new AbortController().signal, undefined, jest.fn()
        );

        expect(mockRunDashboardAgent).toHaveBeenCalledWith(
            expect.anything(), expect.anything(), expect.anything(),
            expect.anything(), expect.anything(), expect.anything(),
            expect.anything(), expect.anything(), expect.anything(),
            expect.any(Array), expect.any(String),
            'v1',
            false,
        );
    });

    it('defaults to v1 when context has no schema capability line', async () => {
        const contextNoSchema = 'Grafana version: 12.0.0\nUser: testuser';

        await runOrchestration(
            [userMsg], contextNoSchema, [], {}, 'standard', 10,
            new AbortController().signal, undefined, jest.fn()
        );

        expect(mockRunDashboardAgent).toHaveBeenCalledWith(
            expect.anything(), expect.anything(), expect.anything(),
            expect.anything(), expect.anything(), expect.anything(),
            expect.anything(), expect.anything(), expect.anything(),
            expect.any(Array), expect.any(String),
            'v1',
            false,
        );
    });
});
