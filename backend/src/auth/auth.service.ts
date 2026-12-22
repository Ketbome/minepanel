import { BadRequestException, Injectable, InternalServerErrorException, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, LessThan, Like, MoreThan, Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'node:crypto';
import { PayloadToken } from './models/token.model';
import { UsersService } from 'src/users/services/users.service';
import { RefreshToken } from './entities/refresh-token.entity';
import { PasswordResetToken } from './entities/password-reset-token.entity';
import { ApiToken } from './entities/api-token.entity';
import { SetupAdminDto } from './dtos/auth.dto';
import { AuthMailService } from './auth-mail.service';
import { CreateUserInvitationDto } from 'src/users/dtos/users.dto';
import { AuditLogService } from 'src/users/services/audit-log.service';
import { InstanceSettingsService } from 'src/settings/instance-settings.service';

// A rotated refresh token stays usable this long so concurrent refreshes
// (two tabs, a restored browser session) don't invalidate each other.
const ROTATION_GRACE_MS = 60 * 1000;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly usersService: UsersService,
    private readonly configService: ConfigService,
    private readonly authMailService: AuthMailService,
    private readonly auditLogService: AuditLogService,
    private readonly instanceSettings: InstanceSettingsService,
    @InjectRepository(RefreshToken)
    private readonly refreshTokenRepo: Repository<RefreshToken>,
    @InjectRepository(PasswordResetToken)
    private readonly passwordResetTokenRepo: Repository<PasswordResetToken>,
  ) {}

  async validateUser(identifier: string, password: string): Promise<PayloadToken | null> {
    try {
      const user = await this.usersService.getUserByUsernameOrEmail(identifier);

      if (!user?.isActive || !user.password) {
        return null;
      }

      const validPassword = await bcrypt.compare(password, user.password);

      if (validPassword) {
        return {
          userId: user.id,
          username: user.username,
          role: user.role,
        };
      }

      return null;
    } catch (error) {
      console.error('Error validating user:', error);
      return null;
    }
  }

  async getSetupStatus() {
    const [oidc, passwordRecoveryEnabled] = await Promise.all([this.instanceSettings.getOidc(), this.isPasswordRecoveryEnabled()]);

    return {
      requiresSetup: !(await this.usersService.hasUsers()),
      passwordRecoveryEnabled,
      sso: {
        enabled: oidc.enabled,
        providerName: oidc.providerName,
        passwordLoginDisabled: oidc.disablePasswordLogin && oidc.enabled,
        loginUrl: '/auth/oidc/login',
      },
    };
  }

  async loginWithOidc(profile: { sub: string; email?: string | null; emailVerified?: boolean; username?: string | null }) {
    const user = await this.usersService.findOrProvisionOidcUser(profile);

    const tokens = await this.generateJwt({
      userId: user.id,
      username: user.username,
      role: user.role,
    });

    return { ...tokens, userId: user.id };
  }

  async createInitialAdmin(dto: SetupAdminDto) {
    const user = await this.usersService.createInitialAdmin(dto);

    return this.generateJwt({
      userId: user.id,
      username: user.username,
      role: user.role,
    });
  }

  async getSessionUser(userId: number) {
    const user = await this.usersService.getRequiredUserById(userId);

    return {
      userId: user.id,
      username: user.username,
      role: user.role,
      access: this.usersService.buildUserAccessState(user),
    };
  }

  async generateJwt(user: PayloadToken) {
    const payload: PayloadToken = {
      username: user.username,
      userId: user.userId,
      role: user.role,
    };
    
    const accessToken = this.jwtService.sign(payload);
    const refreshToken = await this.createRefreshToken(user.userId);
    const decodedToken = this.jwtService.decode(accessToken) as { exp?: number; iat?: number } | null;
    const expiresIn = decodedToken?.exp && decodedToken?.iat ? decodedToken.exp - decodedToken.iat : 900;
    
    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      username: user.username,
      expires_in: expiresIn,
    };
  }

  private async createRefreshToken(userId: number): Promise<string> {
    const token = randomBytes(32).toString('hex');

    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7); // 7 days

    // Drop revoked/expired tokens so the table doesn't grow unbounded
    await this.refreshTokenRepo.delete([{ revoked: true }, { expiresAt: LessThan(new Date()) }]);

    await this.refreshTokenRepo.save({
      userId,
      token: this.hashToken(token),
      expiresAt,
      revoked: false,
    });

    return token;
  }

  // The token is 256 random bits, so a plain sha256 is enough at rest and lets a
  // refresh look its row up directly. Rows written before this change hold a
  // bcrypt hash and can only be matched by comparing each one.
  private async findRefreshToken(token: string): Promise<RefreshToken | null> {
    const stored = await this.refreshTokenRepo.findOne({
      where: { token: this.hashToken(token), revoked: false },
      relations: { user: true },
    });
    if (stored) return stored;

    const legacy = await this.refreshTokenRepo.find({
      where: { token: Like('$2%'), revoked: false, expiresAt: MoreThan(new Date()) },
      relations: { user: true },
    });
    for (const row of legacy) {
      if (await bcrypt.compare(token, row.token)) return row;
    }

    return null;
  }

  async refreshSession(token: string) {
    const storedToken = await this.findRefreshToken(token);
    if (!storedToken) return null;

    if (storedToken.expiresAt < new Date()) {
      await this.refreshTokenRepo.update(storedToken.id, { revoked: true });
      return null;
    }

    if (!storedToken.user?.isActive) {
      return null;
    }

    // Rotate: let the old token expire after a short grace window instead of
    // revoking it outright, otherwise a second refresh racing with this one
    // fails and clears the cookies the first one just set.
    const graceEnd = new Date(Math.min(storedToken.expiresAt.getTime(), Date.now() + ROTATION_GRACE_MS));
    await this.refreshTokenRepo.update(storedToken.id, { expiresAt: graceEnd });

    const tokens = await this.generateJwt({
      userId: storedToken.user.id,
      username: storedToken.user.username,
      role: storedToken.user.role,
    });

    // A password reset that ran between the lookup and the save above revoked
    // every token of this user; the pair we just issued must not outlive it.
    const current = await this.refreshTokenRepo.findOne({ where: { id: storedToken.id } });
    if (!current || current.revoked) {
      await this.refreshTokenRepo.update({ token: this.hashToken(tokens.refresh_token) }, { revoked: true });
      return null;
    }

    return tokens;
  }

  async revokeRefreshToken(token: string): Promise<void> {
    const storedToken = await this.findRefreshToken(token);
    if (storedToken) {
      await this.refreshTokenRepo.update(storedToken.id, { revoked: true });
    }
  }

  async generateHash(password: string): Promise<string> {
    return bcrypt.hash(password, 12);
  }

  async createPasswordReset(email: string): Promise<void> {
    if (!(await this.isPasswordRecoveryEnabled())) {
      throw new ServiceUnavailableException('Password recovery is not configured');
    }

    const user = await this.usersService.getUserByEmail(email);
    if (!user?.isActive || !user.email) {
      return;
    }

    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = this.hashToken(rawToken);
    const expiresAt = new Date(Date.now() + this.getPasswordResetTtlMinutes() * 60 * 1000);

    await this.passwordResetTokenRepo.update({ userId: user.id, usedAt: IsNull() }, { usedAt: new Date() });
    await this.passwordResetTokenRepo.save({
      userId: user.id,
      tokenHash,
      expiresAt,
      usedAt: null,
    });

    try {
      await this.authMailService.sendPasswordResetEmail(user.email, user.username, this.buildPasswordResetUrl(rawToken));
    } catch (error) {
      this.logger.error('Failed to send password reset email', error instanceof Error ? error.stack : undefined);
      throw new InternalServerErrorException('Unable to send password reset email');
    }
  }

  async resetPassword(token: string, password: string): Promise<void> {
    const passwordResetToken = await this.passwordResetTokenRepo.findOne({
      where: { tokenHash: this.hashToken(token) },
      relations: { user: true },
    });

    if (
      !passwordResetToken ||
      passwordResetToken.usedAt ||
      passwordResetToken.expiresAt < new Date() ||
      !passwordResetToken.user?.isActive
    ) {
      throw new BadRequestException('Invalid or expired password reset token');
    }

    passwordResetToken.user.password = await bcrypt.hash(password, 12);
    // The link was sent to that address
    passwordResetToken.user.emailVerified = true;
    await this.passwordResetTokenRepo.manager.save(passwordResetToken.user);

    const usedAt = new Date();
    await this.passwordResetTokenRepo.update({ userId: passwordResetToken.userId, usedAt: IsNull() }, { usedAt });
    await this.refreshTokenRepo.update({ userId: passwordResetToken.userId, revoked: false }, { revoked: true });
    await this.passwordResetTokenRepo.manager.delete(ApiToken, { userId: passwordResetToken.userId });
  }

  async createInvitation(dto: CreateUserInvitationDto, actor: PayloadToken, actorIsAdmin: boolean = false) {
    const result = await this.usersService.createInvitation(dto, actorIsAdmin);
    const shouldSendEmail = !!result.invitation.email && (await this.authMailService.isConfigured());

    if (shouldSendEmail) {
      await this.authMailService.sendUserInvitationEmail(result.invitation.email, result.inviteUrl);
    }

    await this.auditLogService.record({
      actorUserId: actor.userId,
      actorUsername: actor.username,
      category: 'invitations',
      action: 'create_invitation',
      summary: `Created invitation${result.invitation.email ? ` for ${result.invitation.email}` : ''}`,
      metadata: { invitationId: result.invitation.id, emailSent: shouldSendEmail },
    });

    return {
      id: result.invitation.id,
      email: result.invitation.email,
      role: result.invitation.role,
      access: {
        permissions: result.invitation.permissions,
        serverAccess: result.invitation.serverAccess ?? [],
      },
      expiresAt: result.invitation.expiresAt,
      inviteUrl: result.inviteUrl,
      emailSent: shouldSendEmail,
    };
  }

  async getActiveInvitations() {
    const invitations = await this.usersService.getActiveInvitations();

    return invitations.map((invitation) => ({
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      access: {
        permissions: invitation.permissions,
        serverAccess: invitation.serverAccess ?? [],
      },
      expiresAt: invitation.expiresAt,
      createdAt: invitation.createdAt,
    }));
  }

  async getInvitationLink(id: number, actor: PayloadToken, actorIsAdmin: boolean) {
    const inviteUrl = await this.usersService.getInvitationLink(id, actorIsAdmin);

    await this.auditLogService.record({
      actorUserId: actor.userId,
      actorUsername: actor.username,
      category: 'invitations',
      action: 'copy_invitation_link',
      summary: `Copied invitation link for invitation ${id}`,
      metadata: { invitationId: id },
    });

    return { inviteUrl };
  }

  async getInvitation(token: string) {
    const invitation = await this.usersService.getInvitationByToken(token);

    return {
      email: invitation.email,
      role: invitation.role,
      access: {
        permissions: invitation.permissions,
        serverAccess: invitation.serverAccess ?? [],
      },
      expiresAt: invitation.expiresAt,
    };
  }

  async acceptInvitation(token: string, username: string, password: string, email?: string) {
    const user = await this.usersService.acceptInvitation(token, {
      username,
      password,
      email,
    });

    await this.auditLogService.record({
      actorUserId: user.id,
      actorUsername: user.username,
      category: 'invitations',
      action: 'accept_invitation',
      summary: 'Accepted invitation and completed registration',
    });

    return this.generateJwt({
      userId: user.id,
      username: user.username,
      role: user.role,
    });
  }

  isPasswordRecoveryEnabled(): Promise<boolean> {
    return this.authMailService.isConfigured();
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private getPasswordResetTtlMinutes(): number {
    const ttl = this.configService.get<number>('passwordResetTokenExpiresInMinutes');

    return Number.isFinite(ttl) && ttl > 0 ? ttl : 60;
  }

  private buildPasswordResetUrl(token: string): string {
    const frontendUrl = this.configService.get<string>('frontendUrl');
    if (!frontendUrl) {
      throw new ServiceUnavailableException('FRONTEND_URL is not configured');
    }

    const url = new URL(frontendUrl);
    url.searchParams.set('resetToken', token);

    return url.toString();
  }
}
