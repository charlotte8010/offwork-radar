import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { NeedLogin } from '@lark-apaas/fullstack-nestjs-core';
import {
  ApplyTopicScanResponse,
  AssistantChatMessage,
  AssistantExecuteResponse,
  AssistantFeishuSearchJobDto,
  AssistantPlanJobDto,
  AssistantPlanResponse,
  BoardResponse,
  CategoriesResponse,
  DeleteCategoryResponse,
  DeleteRadarItemResponse,
  DeleteTopicLogResponse,
  DeleteTopicResponse,
  FetchLlmModelsResponse,
  LlmConfigDto,
  RadarItemDto,
  ReorderTopicResponse,
  SyncStatusDto,
  TestLlmConfigResponse,
  TopicDto,
  TopicLogDto,
  TopicScanJobDto,
} from '@shared/api.interface';
import {
  ApplyTopicScanDto,
  AssistantExecuteDto,
  AssistantPlanDto,
  CreateCategoryDto,
  CreateRadarItemDto,
  CreateTopicDto,
  CreateTopicLogDto,
  FetchLlmModelsDto,
  MergeTopicDto,
  RenameCategoryDto,
  ReorderTopicDto,
  RestoreCategoryDto,
  RestoreRadarItemDto,
  StartAssistantFeishuSearchDto,
  StartTopicScanDto,
  TestLlmConfigDto,
  UpdateLlmConfigDto,
  UpdateRadarItemDto,
  UpdateTopicDto,
  UpdateTopicLogDto,
} from './radar.dto';
import { RadarService } from './radar.service';

@Controller('api/radar')
export class RadarController {
  constructor(private readonly radarService: RadarService) {}

  @Get('board')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate')
  async getBoard(): Promise<BoardResponse> {
    return this.radarService.getBoard();
  }

  @Get('sync-status')
  async getSyncStatus(): Promise<SyncStatusDto> {
    return this.radarService.getSyncStatus();
  }

  @NeedLogin()
  @Post('sync-trigger')
  async triggerSync(): Promise<SyncStatusDto> {
    return this.radarService.triggerSync();
  }

  @Get('llm-config')
  async getLlmConfig(): Promise<LlmConfigDto> {
    return this.radarService.getLlmConfig();
  }

  @NeedLogin()
  @Put('llm-config')
  async updateLlmConfig(@Body() dto: UpdateLlmConfigDto): Promise<LlmConfigDto> {
    return this.radarService.updateLlmConfig(dto);
  }

  @NeedLogin()
  @Post('llm-config/test')
  async testLlmConfig(@Body() dto: TestLlmConfigDto): Promise<TestLlmConfigResponse> {
    return this.radarService.testLlmConfig(dto);
  }

  @NeedLogin()
  @Post('llm-config/models')
  async fetchLlmModels(@Body() dto: FetchLlmModelsDto): Promise<FetchLlmModelsResponse> {
    return this.radarService.fetchLlmModels(dto);
  }

  @NeedLogin()
  @Post('items/restore')
  async restoreItem(@Body() dto: RestoreRadarItemDto): Promise<RadarItemDto> {
    return this.radarService.restoreItem(dto);
  }

  @NeedLogin()
  @Post('items')
  async createItem(@Body() dto: CreateRadarItemDto): Promise<RadarItemDto> {
    return this.radarService.createItem(dto);
  }

  @NeedLogin()
  @Patch('items/:id')
  async updateItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateRadarItemDto,
  ): Promise<RadarItemDto> {
    return this.radarService.updateItem(id, dto);
  }

  @NeedLogin()
  @Delete('items/:id')
  async deleteItem(@Param('id', ParseUUIDPipe) id: string): Promise<DeleteRadarItemResponse> {
    return this.radarService.deleteItem(id);
  }

  @NeedLogin()
  @Post('categories/restore')
  async restoreCategory(@Body() dto: RestoreCategoryDto): Promise<CategoriesResponse> {
    return this.radarService.restoreCategory(dto);
  }

  @NeedLogin()
  @Post('categories')
  async createCategory(@Body() dto: CreateCategoryDto): Promise<CategoriesResponse> {
    return this.radarService.createCategory(dto.name);
  }

  @NeedLogin()
  @Patch('categories/:name')
  async renameCategory(
    @Param('name') name: string,
    @Body() dto: RenameCategoryDto,
  ): Promise<CategoriesResponse> {
    return this.radarService.renameCategory(decodeURIComponent(name), dto.newName);
  }

  @NeedLogin()
  @Delete('categories/:name')
  async deleteCategory(@Param('name') name: string): Promise<DeleteCategoryResponse> {
    return this.radarService.deleteCategory(decodeURIComponent(name));
  }

  @NeedLogin()
  @Post('topics')
  async createTopic(@Body() dto: CreateTopicDto): Promise<TopicDto> {
    return this.radarService.createTopic(dto);
  }

  @NeedLogin()
  @Post('topics/reorder')
  async reorderTopic(@Body() dto: ReorderTopicDto): Promise<ReorderTopicResponse> {
    return this.radarService.reorderTopic(dto);
  }

  @NeedLogin()
  @Patch('topics/:id')
  async updateTopic(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTopicDto,
  ): Promise<TopicDto> {
    return this.radarService.updateTopic(id, dto);
  }

  @NeedLogin()
  @Post('topics/:id/merge')
  async mergeTopic(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MergeTopicDto,
  ): Promise<TopicDto> {
    return this.radarService.mergeTopic(id, dto.targetTopicId);
  }

  @NeedLogin()
  @Delete('topics/:id')
  async deleteTopic(@Param('id', ParseUUIDPipe) id: string): Promise<DeleteTopicResponse> {
    return this.radarService.deleteTopic(id);
  }

  @NeedLogin()
  @Post('topics/:id/logs')
  async createTopicLog(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateTopicLogDto,
  ): Promise<TopicLogDto> {
    return this.radarService.createTopicLog(id, dto);
  }

  @NeedLogin()
  @Patch('topic-logs/:id')
  async updateTopicLog(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTopicLogDto,
  ): Promise<TopicLogDto> {
    return this.radarService.updateTopicLog(id, dto);
  }

  @NeedLogin()
  @Delete('topic-logs/:id')
  async deleteTopicLog(@Param('id', ParseUUIDPipe) id: string): Promise<DeleteTopicLogResponse> {
    return this.radarService.deleteTopicLog(id);
  }

  @Get('topic-scan/status')
  async getTopicScanStatus(): Promise<TopicScanJobDto> {
    return this.radarService.getTopicScanStatus();
  }

  @NeedLogin()
  @Post('topic-scan/start')
  async startTopicScan(@Body() dto: StartTopicScanDto): Promise<TopicScanJobDto> {
    return this.radarService.startTopicScan(dto);
  }

  @NeedLogin()
  @Post('topic-scan/todos-only')
  async scanTopicTodosOnly(@Body() dto: StartTopicScanDto): Promise<TopicScanJobDto> {
    return this.radarService.scanTopicTodosOnly(dto);
  }

  @NeedLogin()
  @Post('topic-scan/apply')
  async applyTopicScan(@Body() dto: ApplyTopicScanDto): Promise<ApplyTopicScanResponse> {
    return this.radarService.applyTopicScan(dto);
  }

  @NeedLogin()
  @Post('assistant/plan')
  async planAssistant(@Body() dto: AssistantPlanDto): Promise<AssistantPlanResponse> {
    return this.radarService.planAssistant(dto);
  }

  @Get('assistant/plan-job/status')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate')
  async getAssistantPlanJobStatus(): Promise<AssistantPlanJobDto> {
    return this.radarService.getAssistantPlanJobStatus();
  }

  @NeedLogin()
  @Post('assistant/execute')
  async executeAssistant(@Body() dto: AssistantExecuteDto): Promise<AssistantExecuteResponse> {
    return this.radarService.executeAssistantOperations(dto);
  }

  @NeedLogin()
  @Post('assistant/feishu-search/start')
  async startAssistantFeishuSearch(
    @Body() dto: StartAssistantFeishuSearchDto,
  ): Promise<AssistantFeishuSearchJobDto> {
    return this.radarService.startAssistantFeishuSearch(dto);
  }

  @Get('assistant/feishu-search/status')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate')
  async getAssistantFeishuSearchStatus(): Promise<AssistantFeishuSearchJobDto> {
    return this.radarService.getAssistantFeishuSearchStatus();
  }
}
