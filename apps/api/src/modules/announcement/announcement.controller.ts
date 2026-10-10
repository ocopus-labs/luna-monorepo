import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  HttpCode,
  HttpStatus,
  ParseIntPipe,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse, ApiQuery } from '@nestjs/swagger';
import { Roles, Session } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  AnnouncementService,
  type AnnouncementActor,
} from './announcement.service';
import { CreateAnnouncementDto } from './dto/create-announcement.dto';
import { UpdateAnnouncementDto } from './dto/update-announcement.dto';
import {
  ActiveAnnouncementsDto,
  AnnouncementDto,
  AnnouncementListDto,
  AnnouncementMutationDto,
} from './dto/announcement-response.dto';
import { Sanitize, UserSession } from 'src/lib/common';
import { AdminTwoFactorGuard } from 'src/modules/admin';

function actorOf(session: UserSession, req: Request): AnnouncementActor {
  const ua = req.headers['user-agent'];
  return {
    adminId: session.user.id,
    ipAddress: req.ip,
    userAgent: typeof ua === 'string' ? ua : ua?.[0],
  };
}

// ==================== ADMIN ENDPOINTS (pa16) ====================

/**
 * Announcements CRUD for the console: SUPER_ADMIN with two-step
 * verification like the rest of `/admin`, whitelisted bodies, and a
 * platform audit row for every mutation (§8).
 */
@Controller('admin/announcements')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Roles([USER_ROLES.SUPER_ADMIN])
@UseGuards(AdminTwoFactorGuard)
@Sanitize()
export class AdminAnnouncementController {
  constructor(private announcementService: AnnouncementService) {}

  /** All announcements (paginated, includes inactive/expired). */
  @Get()
  @ApiOkResponse({ type: AnnouncementListDto })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  async getAll(
    @Query('page', new ParseIntPipe({ optional: true })) page: number = 1,
    @Query('limit', new ParseIntPipe({ optional: true })) limit: number = 20,
  ): Promise<AnnouncementListDto> {
    return this.announcementService.getAll(
      page,
      limit,
    ) as Promise<AnnouncementListDto>;
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOkResponse({ type: AnnouncementMutationDto })
  async create(
    @Body() dto: CreateAnnouncementDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<AnnouncementMutationDto> {
    const announcement = await this.announcementService.create(
      dto,
      actorOf(session, req),
    );
    return {
      message: 'Announcement created successfully',
      announcement: announcement as unknown as AnnouncementDto,
    };
  }

  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AnnouncementMutationDto })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateAnnouncementDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<AnnouncementMutationDto> {
    const announcement = await this.announcementService.update(
      id,
      dto,
      actorOf(session, req),
    );
    return {
      message: 'Announcement updated successfully',
      announcement: announcement as unknown as AnnouncementDto,
    };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async remove(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.announcementService.remove(id, actorOf(session, req));
  }

  /** Toggle publish status (isActive). */
  @Patch(':id/publish')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AnnouncementMutationDto })
  async togglePublish(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<AnnouncementMutationDto> {
    const announcement = await this.announcementService.togglePublish(
      id,
      actorOf(session, req),
    );
    return {
      message: `Announcement ${announcement.isActive ? 'published' : 'unpublished'} successfully`,
      announcement: announcement as unknown as AnnouncementDto,
    };
  }
}

// ==================== USER ENDPOINTS ====================

@Controller('announcements')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
export class UserAnnouncementController {
  constructor(private announcementService: AnnouncementService) {}

  /** Active announcements for the current user, targeted by their business roles and plans. */
  @Get('active')
  @ApiOkResponse({ type: ActiveAnnouncementsDto })
  async getActive(
    @Session() session: UserSession,
  ): Promise<ActiveAnnouncementsDto> {
    const announcements = await this.announcementService.getActiveForUser(
      session.user.id,
      session.user.role,
    );
    // The public shape: never the posting admin or the targeting internals.
    return {
      announcements: announcements.map((a) => ({
        id: a.id,
        title: a.title,
        content: a.content,
        type: a.type,
        isPinned: a.isPinned,
        publishAt: a.publishAt,
        expiresAt: a.expiresAt,
        createdAt: a.createdAt,
      })),
    };
  }

  /** Dismiss an announcement for the current user. */
  @Post(':id/dismiss')
  @HttpCode(HttpStatus.OK)
  async dismiss(@Param('id') id: string, @Session() session: UserSession) {
    return this.announcementService.dismiss(id, session.user.id);
  }
}
