import { Controller, Get, UseGuards, Request, ValidationPipe, Body, Post, Param, Patch, Delete, Put } from '@nestjs/common';
import { JwtAuthGuard } from 'src/auth/guards/auth.guard';
import { PayloadToken } from 'src/auth/models/token.model';
import { UsersService } from '../services/users.service';
import { ChangePasswordDto, ConfirmEmailChangeDto, CreateUsersDto, UpdateProfileDto, UpdateUserAccessDto, UpdateUserRoleDto, UpdateUsersDto } from '../dtos/users.dto';
import { AccessControlService } from '../services/access-control.service';
import { Request as ExpressRequest } from 'express';
import { AuditLogService } from '../services/audit-log.service';
import { BadRequestException } from '@nestjs/common';
import { Throttle, ThrottlerGuard, seconds } from '@nestjs/throttler';
import { SessionOnly } from 'src/auth/decorators/session-only.decorator';

@Controller('users')
@UseGuards(JwtAuthGuard)
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly accessControlService: AccessControlService,
    private readonly auditLogService: AuditLogService,
  ) {}

  private async getCurrentUser(req: ExpressRequest & { user: PayloadToken }) {
    return this.usersService.getRequestUser(req.user);
  }

  @Get()
  async getUsers(@Request() req) {
    this.accessControlService.assertManageUsers(await this.getCurrentUser(req));
    return (await this.usersService.getUsers()).map((user) => this.usersService.serializeUser(user));
  }

  @Get('one')
  async getUserById(@Request() req) {
    const user = await this.getCurrentUser(req);

    return {
      ...this.usersService.serializeUser(user),
    };
  }

  @SessionOnly()
  @Patch('profile')
  async updateProfile(@Request() req, @Body(new ValidationPipe()) dto: UpdateProfileDto) {
    const user = req.user as PayloadToken;
    const result = await this.usersService.requestEmailChange(user.userId, dto);

    if (result.requiresConfirmation) {
      await this.auditLogService.record({
        actorUserId: user.userId,
        actorUsername: user.username,
        category: 'account',
        action: 'request_email_change',
        summary: `Requested email change to ${result.pendingEmail}`,
      });

      return result;
    }

    await this.auditLogService.record({
      actorUserId: user.userId,
      actorUsername: user.username,
      category: 'account',
      action: 'update_profile_email',
      summary: 'Updated account email',
    });

    return {
      requiresConfirmation: false,
      user: this.usersService.serializeUser(result.user!),
    };
  }

  // The code is six digits, so guessing has to be rate limited.
  @SessionOnly()
  @Post('profile/confirm-email')
  @Throttle({ default: { limit: 10, ttl: seconds(300) } })
  @UseGuards(ThrottlerGuard)
  async confirmEmailChange(@Request() req, @Body(new ValidationPipe()) dto: ConfirmEmailChangeDto) {
    const user = req.user as PayloadToken;

    try {
      const updatedUser = await this.usersService.confirmEmailChange(user.userId, dto.code);

      await this.auditLogService.record({
        actorUserId: user.userId,
        actorUsername: user.username,
        category: 'account',
        action: 'confirm_email_change',
        summary: 'Confirmed email change',
      });

      return this.usersService.serializeUser(updatedUser);
    } catch (error) {
      await this.auditLogService.record({
        actorUserId: user.userId,
        actorUsername: user.username,
        category: 'account',
        action: 'confirm_email_change_failed',
        outcome: 'error',
        summary: 'Failed to confirm email change',
      });

      if (error instanceof BadRequestException) {
        throw error;
      }

      throw error;
    }
  }

  @SessionOnly()
  @Post()
  async createUser(@Request() req, @Body(new ValidationPipe()) dto: CreateUsersDto) {
    const currentUser = await this.getCurrentUser(req);
    this.accessControlService.assertManageUsers(currentUser);
    const user = await this.usersService.createUser(dto, this.accessControlService.isAdmin(currentUser));

    await this.auditLogService.record({
      actorUserId: currentUser.id,
      actorUsername: currentUser.username,
      category: 'users',
      action: 'create_user',
      summary: `Created user ${user.username}`,
      metadata: { targetUserId: user.id, targetUsername: user.username },
    });

    return this.usersService.serializeUser(user);
  }

  @SessionOnly()
  @Put('/username/:username')
  async updateUserByUsername(@Request() req, @Param('username') username: string, @Body(new ValidationPipe()) dto: UpdateUsersDto) {
    const currentUser = await this.getCurrentUser(req);
    this.accessControlService.assertManageUsers(currentUser);
    return this.usersService.updateUserByUsername(username, dto, this.accessControlService.isAdmin(currentUser)).then((user) => this.usersService.serializeUser(user));
  }

  @SessionOnly()
  @Patch(':id')
  async updateUser(@Request() req, @Param('id') id: number, @Body(new ValidationPipe()) dto: UpdateUsersDto) {
    const currentUser = await this.getCurrentUser(req);
    this.accessControlService.assertManageUsers(currentUser);
    return this.usersService.updateUser(id, dto, this.accessControlService.isAdmin(currentUser)).then((user) => this.usersService.serializeUser(user));
  }

  // Role changes are admin-only on purpose: `manageUsers` is delegated, and a
  // delegate able to hand out ADMIN could escalate itself past every check.
  @SessionOnly()
  @Patch(':id/role')
  async updateUserRole(@Request() req, @Param('id') id: number, @Body(new ValidationPipe()) dto: UpdateUserRoleDto) {
    const currentUser = await this.getCurrentUser(req);
    this.accessControlService.assertIsAdmin(currentUser);
    const user = await this.usersService.updateUserRole(id, dto.role);

    await this.auditLogService.record({
      actorUserId: currentUser.id,
      actorUsername: currentUser.username,
      category: 'users',
      action: 'update_user_role',
      summary: `Changed role of ${user.username} to ${user.role}`,
      metadata: { targetUserId: user.id, targetUsername: user.username, role: user.role },
    });

    return this.usersService.serializeUser(user);
  }

  @SessionOnly()
  @Patch(':id/access')
  async updateUserAccess(@Request() req, @Param('id') id: number, @Body(new ValidationPipe()) dto: UpdateUserAccessDto) {
    const currentUser = await this.getCurrentUser(req);
    this.accessControlService.assertManageUsers(currentUser);
    const user = await this.usersService.updateUserAccess(id, dto, this.accessControlService.isAdmin(currentUser));

    await this.auditLogService.record({
      actorUserId: currentUser.id,
      actorUsername: currentUser.username,
      category: 'users',
      action: 'update_user_access',
      summary: `Updated access for ${user.username}`,
      metadata: { targetUserId: user.id, targetUsername: user.username },
    });

    return this.usersService.serializeUser(user);
  }

  @SessionOnly()
  @Delete(':id')
  async deleteUser(@Request() req, @Param('id') id: number) {
    const currentUser = await this.getCurrentUser(req);
    this.accessControlService.assertManageUsers(currentUser);
    const targetUser = await this.usersService.getRequiredUserById(id);
    await this.usersService.deleteUser(id);

    await this.auditLogService.record({
      actorUserId: currentUser.id,
      actorUsername: currentUser.username,
      category: 'users',
      action: 'delete_user',
      summary: `Deleted user ${targetUser.username}`,
      metadata: { targetUserId: targetUser.id, targetUsername: targetUser.username },
    });

    return {
      success: true,
      message: 'User deleted successfully',
    };
  }

  @SessionOnly()
  @Post('change-password')
  async changePassword(@Request() req, @Body(new ValidationPipe()) dto: ChangePasswordDto) {
    const user = req.user as PayloadToken;
    const result = await this.usersService.changePassword(user.userId, dto, req.cookies?.refresh_token);

    await this.auditLogService.record({
      actorUserId: user.userId,
      actorUsername: user.username,
      category: 'account',
      action: 'change_password',
      summary: 'Changed account password',
    });

    return result;
  }
}
