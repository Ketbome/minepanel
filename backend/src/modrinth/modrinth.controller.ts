import { Controller, Get, Param, Query, UseGuards, ValidationPipe } from '@nestjs/common';
import { ThrottlerGuard, Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/guards/auth.guard';
import { Public } from '../auth/decorators/public.decorator';
import { ModrinthService } from './modrinth.service';
import { SearchModrinthModsQueryDto } from './dto/search-mods.query.dto';
import { ProjectVersionsQueryDto } from './dto/project-versions.query.dto';
import { ModCategoriesQueryDto } from './dto/mod-categories.query.dto';

@Controller('modrinth')
@UseGuards(JwtAuthGuard, ThrottlerGuard)
export class ModrinthController {
  constructor(private readonly modrinthService: ModrinthService) {}

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @Get('mods/search')
  async searchMods(@Query() query: SearchModrinthModsQueryDto) {
    return this.modrinthService.searchMods({
      q: query.q,
      limit: query.limit,
      offset: query.offset,
      minecraftVersion: query.minecraftVersion,
      loader: query.loader,
      projectType: query.projectType,
      sort: query.sort,
      category: query.category,
    });
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @Get('mods/categories')
  async getModCategories(@Query(new ValidationPipe()) query: ModCategoriesQueryDto) {
    return { data: await this.modrinthService.getModCategories(query.projectType ?? 'mod') };
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @Get('projects/resolve')
  async resolveProjects(@Query('refs') refs?: string) {
    const parsed = (refs ?? '').split(',');
    return { data: await this.modrinthService.resolveProjects(parsed) };
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @Get('projects/latest')
  async getLatestProjectVersions(@Query() query: ProjectVersionsQueryDto, @Query('refs') refs?: string) {
    return {
      data: await this.modrinthService.getLatestVersions((refs ?? '').split(','), {
        minecraftVersion: query.minecraftVersion,
        loader: query.loader,
      }),
    };
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @Get('versions/resolve')
  async resolveVersions(@Query('ids') ids?: string) {
    return { data: await this.modrinthService.resolveVersions((ids ?? '').split(',')) };
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @Get('projects/:ref/versions')
  async getProjectVersions(@Param('ref') ref: string, @Query() query: ProjectVersionsQueryDto) {
    return {
      data: await this.modrinthService.getProjectVersions(ref, {
        minecraftVersion: query.minecraftVersion,
        loader: query.loader,
      }),
    };
  }
}
