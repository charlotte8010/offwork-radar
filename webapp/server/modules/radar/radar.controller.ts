import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { NeedLogin } from '@lark-apaas/fullstack-nestjs-core';
import {
  BoardResponse,
  CategoriesResponse,
  DeleteCategoryResponse,
  DeleteRadarItemResponse,
  DeleteTopicLogResponse,
  DeleteTopicResponse,
  FetchLlmModelsResponse,
  LlmConfigDto,
  RadarItemDto,
  SyncStatusDto,
  TestLlmConfigResponse,
  TopicDto,
  TopicLogDto,
} from '@shared/api.interface';
import {
  CreateCategoryDto,
  CreateRadarItemDto,
  CreateTopicDto,
  CreateTopicLogDto,
  FetchLlmModelsDto,
  MergeTopicDto,
  RenameCategoryDto,
  RestoreCategoryDto,
  RestoreRadarItemDto,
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
}
