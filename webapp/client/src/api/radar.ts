import { logger } from '@lark-apaas/client-toolkit/logger';
import { axiosForBackend } from '@lark-apaas/client-toolkit/utils/getAxiosForBackend';
import type {
  ApplyTopicScanRequest,
  ApplyTopicScanResponse,
  AssistantExecuteRequest,
  AssistantExecuteResponse,
  AssistantFeishuSearchJobDto,
  AssistantPlanJobDto,
  AssistantPlanRequest,
  AssistantPlanResponse,
  BoardResponse,
  CategoriesResponse,
  CreateCategoryRequest,
  CreateRadarItemRequest,
  CreateTopicLogRequest,
  CreateTopicRequest,
  DeleteCategoryResponse,
  DeleteRadarItemResponse,
  DeleteTopicLogResponse,
  DeleteTopicResponse,
  FetchLlmModelsRequest,
  FetchLlmModelsResponse,
  LlmConfigDto,
  MergeTopicRequest,
  RadarItemDto,
  RenameCategoryRequest,
  ReorderTopicRequest,
  ReorderTopicResponse,
  RestoreCategoryRequest,
  RestoreRadarItemRequest,
  StartAssistantFeishuSearchRequest,
  StartTopicScanRequest,
  SyncStatusDto,
  TestLlmConfigRequest,
  TestLlmConfigResponse,
  TopicDto,
  TopicLogDto,
  TopicScanJobDto,
  UpdateLlmConfigRequest,
  UpdateRadarItemRequest,
  UpdateTopicLogRequest,
  UpdateTopicRequest,
} from '@shared/api.interface';

function isTransientGatewayError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as {
    code?: unknown;
    message?: unknown;
    response?: { status?: unknown; data?: unknown };
  };
  const status = typeof errObj.response?.status === 'number' ? errObj.response.status : 0;
  if (status >= 400 && status < 500 && status !== 429) {
    return false;
  }
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const code = typeof errObj.code === 'string' ? errObj.code.toUpperCase() : '';
  if (code === 'ECONNABORTED' || code === 'ERR_NETWORK' || code === 'ETIMEDOUT') {
    return true;
  }
  const msgParts: string[] = [];
  if (typeof errObj.message === 'string') msgParts.push(errObj.message);
  if (errObj.response?.data !== undefined) {
    try {
      msgParts.push(
        typeof errObj.response.data === 'string'
          ? errObj.response.data
          : JSON.stringify(errObj.response.data),
      );
    } catch {
      // Ignore serialization failures
    }
  }
  const hay = msgParts.join(' ').toLowerCase();
  return (
    hay.includes('network error') ||
    hay.includes('timeout') ||
    hay.includes('500002593')
  );
}

async function withTransientRetry<T>(
  fn: () => Promise<T>,
  delaysMs: readonly number[] = [800, 1500],
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (error) {
      if (attempt >= delaysMs.length || !isTransientGatewayError(error)) {
        throw error;
      }
      const waitMs: number = delaysMs[attempt];
      attempt += 1;
      logger.warn(`检测到瞬时网关或网络波动，${waitMs}ms 后进行第 ${attempt} 次重试`, error);
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, waitMs);
      });
    }
  }
}

export async function fetchBoard(): Promise<BoardResponse> {
  try {
    const res = await withTransientRetry(() =>
      axiosForBackend<BoardResponse>({
        url: '/api/radar/board',
        method: 'GET',
        params: { _t: Date.now() },
      }),
    );
    return res.data;
  } catch (error) {
    logger.error('获取早会与待办看板失败', error);
    throw error;
  }
}

export async function createRadarItem(payload: CreateRadarItemRequest): Promise<RadarItemDto> {
  try {
    const res = await axiosForBackend<RadarItemDto>({
      url: '/api/radar/items',
      method: 'POST',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('创建待办失败', error);
    throw error;
  }
}

export async function updateRadarItem(
  id: string,
  payload: UpdateRadarItemRequest,
): Promise<RadarItemDto> {
  try {
    const res = await withTransientRetry(() =>
      axiosForBackend<RadarItemDto>({
        url: `/api/radar/items/${id}`,
        method: 'PATCH',
        data: payload,
      }),
    );
    return res.data;
  } catch (error) {
    logger.error('更新待办失败', error);
    throw error;
  }
}

export async function deleteRadarItem(id: string): Promise<DeleteRadarItemResponse> {
  try {
    const res = await withTransientRetry(() =>
      axiosForBackend<DeleteRadarItemResponse>({
        url: `/api/radar/items/${id}`,
        method: 'DELETE',
      }),
    );
    return res.data;
  } catch (error) {
    logger.error('删除待办失败', error);
    throw error;
  }
}

export async function restoreRadarItem(payload: RestoreRadarItemRequest): Promise<RadarItemDto> {
  try {
    const res = await axiosForBackend<RadarItemDto>({
      url: '/api/radar/items/restore',
      method: 'POST',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('恢复待办失败', error);
    throw error;
  }
}

export async function createCategory(payload: CreateCategoryRequest): Promise<CategoriesResponse> {
  try {
    const res = await axiosForBackend<CategoriesResponse>({
      url: '/api/radar/categories',
      method: 'POST',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('新增分组失败', error);
    throw error;
  }
}

export async function renameCategory(
  oldName: string,
  payload: RenameCategoryRequest,
): Promise<CategoriesResponse> {
  try {
    const res = await withTransientRetry(() =>
      axiosForBackend<CategoriesResponse>({
        url: `/api/radar/categories/${encodeURIComponent(oldName)}`,
        method: 'PATCH',
        data: payload,
      }),
    );
    return res.data;
  } catch (error) {
    logger.error('重命名分组失败', error);
    throw error;
  }
}

export async function deleteCategory(name: string): Promise<DeleteCategoryResponse> {
  try {
    const res = await withTransientRetry(() =>
      axiosForBackend<DeleteCategoryResponse>({
        url: `/api/radar/categories/${encodeURIComponent(name)}`,
        method: 'DELETE',
      }),
    );
    return res.data;
  } catch (error) {
    logger.error('删除分组失败', error);
    throw error;
  }
}

export async function restoreCategory(payload: RestoreCategoryRequest): Promise<CategoriesResponse> {
  try {
    const res = await axiosForBackend<CategoriesResponse>({
      url: '/api/radar/categories/restore',
      method: 'POST',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('撤销删除分组失败', error);
    throw error;
  }
}

export async function fetchSyncStatus(): Promise<SyncStatusDto> {
  try {
    const res = await withTransientRetry(() =>
      axiosForBackend<SyncStatusDto>({
        url: '/api/radar/sync-status',
        method: 'GET',
      }),
    );
    return res.data;
  } catch (error) {
    logger.error('查询同步状态失败', error);
    throw error;
  }
}

export async function triggerFeishuSync(): Promise<SyncStatusDto> {
  try {
    const res = await axiosForBackend<SyncStatusDto>({
      url: '/api/radar/sync-trigger',
      method: 'POST',
    });
    return res.data;
  } catch (error) {
    logger.error('触发飞书同步失败', error);
    throw error;
  }
}

export async function createTopic(payload: CreateTopicRequest): Promise<TopicDto> {
  try {
    const res = await axiosForBackend<TopicDto>({
      url: '/api/radar/topics',
      method: 'POST',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('新建事项失败', error);
    throw error;
  }
}

export async function updateTopic(id: string, payload: UpdateTopicRequest): Promise<TopicDto> {
  try {
    const res = await withTransientRetry(() =>
      axiosForBackend<TopicDto>({
        url: `/api/radar/topics/${id}`,
        method: 'PATCH',
        data: payload,
      }),
    );
    return res.data;
  } catch (error) {
    logger.error('更新事项失败', error);
    throw error;
  }
}

export async function reorderTopic(payload: ReorderTopicRequest): Promise<ReorderTopicResponse> {
  try {
    const res = await withTransientRetry(() =>
      axiosForBackend<ReorderTopicResponse>({
        url: '/api/radar/topics/reorder',
        method: 'POST',
        data: payload,
      }),
    );
    return res.data;
  } catch (error) {
    logger.error('调整事项排序失败', error);
    throw error;
  }
}

export async function mergeTopic(id: string, payload: MergeTopicRequest): Promise<TopicDto> {
  try {
    const res = await axiosForBackend<TopicDto>({
      url: `/api/radar/topics/${id}/merge`,
      method: 'POST',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('合并事项失败', error);
    throw error;
  }
}

export async function deleteTopic(id: string): Promise<DeleteTopicResponse> {
  try {
    const res = await withTransientRetry(() =>
      axiosForBackend<DeleteTopicResponse>({
        url: `/api/radar/topics/${id}`,
        method: 'DELETE',
      }),
    );
    return res.data;
  } catch (error) {
    logger.error('删除事项失败', error);
    throw error;
  }
}

export async function createTopicLog(
  topicId: string,
  payload: CreateTopicLogRequest,
): Promise<TopicLogDto> {
  try {
    const res = await axiosForBackend<TopicLogDto>({
      url: `/api/radar/topics/${topicId}/logs`,
      method: 'POST',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('新增事项进度失败', error);
    throw error;
  }
}

export async function updateTopicLog(
  id: string,
  payload: UpdateTopicLogRequest,
): Promise<TopicLogDto> {
  try {
    const res = await withTransientRetry(() =>
      axiosForBackend<TopicLogDto>({
        url: `/api/radar/topic-logs/${id}`,
        method: 'PATCH',
        data: payload,
      }),
    );
    return res.data;
  } catch (error) {
    logger.error('更新事项进度失败', error);
    throw error;
  }
}

export async function deleteTopicLog(id: string): Promise<DeleteTopicLogResponse> {
  try {
    const res = await withTransientRetry(() =>
      axiosForBackend<DeleteTopicLogResponse>({
        url: `/api/radar/topic-logs/${id}`,
        method: 'DELETE',
      }),
    );
    return res.data;
  } catch (error) {
    logger.error('删除事项进度失败', error);
    throw error;
  }
}

export async function fetchLlmConfig(): Promise<LlmConfigDto> {
  try {
    const res = await withTransientRetry(() =>
      axiosForBackend<LlmConfigDto>({
        url: '/api/radar/llm-config',
        method: 'GET',
      }),
    );
    return res.data;
  } catch (error) {
    logger.error('获取模型配置失败', error);
    throw error;
  }
}

export async function updateLlmConfig(payload: UpdateLlmConfigRequest): Promise<LlmConfigDto> {
  try {
    const res = await withTransientRetry(() =>
      axiosForBackend<LlmConfigDto>({
        url: '/api/radar/llm-config',
        method: 'PUT',
        data: payload,
      }),
    );
    return res.data;
  } catch (error) {
    logger.error('保存模型配置失败', error);
    throw error;
  }
}

export async function testLlmConfig(payload: TestLlmConfigRequest): Promise<TestLlmConfigResponse> {
  try {
    const res = await axiosForBackend<TestLlmConfigResponse>({
      url: '/api/radar/llm-config/test',
      method: 'POST',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('测试模型连接失败', error);
    throw error;
  }
}

export async function fetchLlmModels(
  payload: FetchLlmModelsRequest,
): Promise<FetchLlmModelsResponse> {
  try {
    const res = await axiosForBackend<FetchLlmModelsResponse>({
      url: '/api/radar/llm-config/models',
      method: 'POST',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('拉取模型列表失败', error);
    throw error;
  }
}

export async function fetchTopicScanStatus(): Promise<TopicScanJobDto> {
  try {
    const res = await withTransientRetry(() =>
      axiosForBackend<TopicScanJobDto>({
        url: '/api/radar/topic-scan/status',
        method: 'GET',
      }),
    );
    return res.data;
  } catch (error) {
    logger.error('查询事项扫描状态失败', error);
    throw error;
  }
}

export async function startTopicScan(payload: StartTopicScanRequest): Promise<TopicScanJobDto> {
  try {
    const res = await axiosForBackend<TopicScanJobDto>({
      url: '/api/radar/topic-scan/start',
      method: 'POST',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('发起事项AI扫描失败', error);
    throw error;
  }
}

export async function scanTopicTodosOnly(
  payload: StartTopicScanRequest,
): Promise<TopicScanJobDto> {
  try {
    const res = await axiosForBackend<TopicScanJobDto>({
      url: '/api/radar/topic-scan/todos-only',
      method: 'POST',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('云端仅待办扫描失败', error);
    throw error;
  }
}

export async function applyTopicScan(
  payload: ApplyTopicScanRequest,
): Promise<ApplyTopicScanResponse> {
  try {
    const res = await axiosForBackend<ApplyTopicScanResponse>({
      url: '/api/radar/topic-scan/apply',
      method: 'POST',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('应用事项扫描结果失败', error);
    throw error;
  }
}

export async function planAssistant(payload: AssistantPlanRequest): Promise<AssistantPlanResponse> {
  try {
    const res = await axiosForBackend<AssistantPlanResponse>({
      url: '/api/radar/assistant/plan',
      method: 'POST',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('AI 工作台规划失败', error);
    throw error;
  }
}

export async function fetchAssistantPlanJobStatus(): Promise<AssistantPlanJobDto> {
  try {
    const res = await withTransientRetry(() =>
      axiosForBackend<AssistantPlanJobDto>({
        url: '/api/radar/assistant/plan-job/status',
        method: 'GET',
        params: { _t: Date.now() },
      }),
    );
    return res.data;
  } catch (error) {
    logger.error('查询 AI 工作台本地规划状态失败', error);
    throw error;
  }
}

export async function executeAssistant(
  payload: AssistantExecuteRequest,
): Promise<AssistantExecuteResponse> {
  try {
    const res = await axiosForBackend<AssistantExecuteResponse>({
      url: '/api/radar/assistant/execute',
      method: 'POST',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('AI 工作台执行变更失败', error);
    throw error;
  }
}

export async function startAssistantFeishuSearch(
  payload: StartAssistantFeishuSearchRequest,
): Promise<AssistantFeishuSearchJobDto> {
  try {
    const res = await axiosForBackend<AssistantFeishuSearchJobDto>({
      url: '/api/radar/assistant/feishu-search/start',
      method: 'POST',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('发起 AI 工作台飞书检索失败', error);
    throw error;
  }
}

export async function fetchAssistantFeishuSearchStatus(): Promise<AssistantFeishuSearchJobDto> {
  try {
    const res = await withTransientRetry(() =>
      axiosForBackend<AssistantFeishuSearchJobDto>({
        url: '/api/radar/assistant/feishu-search/status',
        method: 'GET',
        params: { _t: Date.now() },
      }),
    );
    return res.data;
  } catch (error) {
    logger.error('查询 AI 工作台飞书检索状态失败', error);
    throw error;
  }
}
