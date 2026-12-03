import { logger } from '@lark-apaas/client-toolkit/logger';
import { axiosForBackend } from '@lark-apaas/client-toolkit/utils/getAxiosForBackend';
import type {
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
  RestoreCategoryRequest,
  RestoreRadarItemRequest,
  SyncStatusDto,
  TestLlmConfigRequest,
  TestLlmConfigResponse,
  TopicDto,
  TopicLogDto,
  UpdateLlmConfigRequest,
  UpdateRadarItemRequest,
  UpdateTopicLogRequest,
  UpdateTopicRequest,
} from '@shared/api.interface';

export async function fetchBoard(): Promise<BoardResponse> {
  try {
    const res = await axiosForBackend<BoardResponse>({
      url: '/api/radar/board',
      method: 'GET',
    });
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
    const res = await axiosForBackend<RadarItemDto>({
      url: `/api/radar/items/${id}`,
      method: 'PATCH',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('更新待办失败', error);
    throw error;
  }
}

export async function deleteRadarItem(id: string): Promise<DeleteRadarItemResponse> {
  try {
    const res = await axiosForBackend<DeleteRadarItemResponse>({
      url: `/api/radar/items/${id}`,
      method: 'DELETE',
    });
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
    const res = await axiosForBackend<CategoriesResponse>({
      url: `/api/radar/categories/${encodeURIComponent(oldName)}`,
      method: 'PATCH',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('重命名分组失败', error);
    throw error;
  }
}

export async function deleteCategory(name: string): Promise<DeleteCategoryResponse> {
  try {
    const res = await axiosForBackend<DeleteCategoryResponse>({
      url: `/api/radar/categories/${encodeURIComponent(name)}`,
      method: 'DELETE',
    });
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
    const res = await axiosForBackend<SyncStatusDto>({
      url: '/api/radar/sync-status',
      method: 'GET',
    });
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
    const res = await axiosForBackend<TopicDto>({
      url: `/api/radar/topics/${id}`,
      method: 'PATCH',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('更新事项失败', error);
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
    const res = await axiosForBackend<DeleteTopicResponse>({
      url: `/api/radar/topics/${id}`,
      method: 'DELETE',
    });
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
    const res = await axiosForBackend<TopicLogDto>({
      url: `/api/radar/topic-logs/${id}`,
      method: 'PATCH',
      data: payload,
    });
    return res.data;
  } catch (error) {
    logger.error('更新事项进度失败', error);
    throw error;
  }
}

export async function deleteTopicLog(id: string): Promise<DeleteTopicLogResponse> {
  try {
    const res = await axiosForBackend<DeleteTopicLogResponse>({
      url: `/api/radar/topic-logs/${id}`,
      method: 'DELETE',
    });
    return res.data;
  } catch (error) {
    logger.error('删除事项进度失败', error);
    throw error;
  }
}

export async function fetchLlmConfig(): Promise<LlmConfigDto> {
  try {
    const res = await axiosForBackend<LlmConfigDto>({
      url: '/api/radar/llm-config',
      method: 'GET',
    });
    return res.data;
  } catch (error) {
    logger.error('获取模型配置失败', error);
    throw error;
  }
}

export async function updateLlmConfig(payload: UpdateLlmConfigRequest): Promise<LlmConfigDto> {
  try {
    const res = await axiosForBackend<LlmConfigDto>({
      url: '/api/radar/llm-config',
      method: 'PUT',
      data: payload,
    });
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
