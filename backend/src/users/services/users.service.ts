import { BadRequestException, ConflictException, ForbiddenException, Injectable, InternalServerErrorException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Not, Repository } from 'typeorm';
import { Users } from '../entities/users.entity';
import { ChangePasswordDto, CreateUserInvitationDto, CreateUsersDto, UpdateProfileDto, UpdateUserAccessDto, UpdateUsersDto } from '../dtos/users.dto';
import * as bcrypt from 'bcrypt';
import { instanceToPlain } from 'class-transformer';
import { Settings } from '../entities/settings.entity';
import { UserInvitation } from '../entities/user-invitation.entity';
import { createHash, randomBytes } from 'node:crypto';
import { ADMIN_GRANTED_PERMISSIONS, applyAdminGrantedPermissions, DEFAULT_USER_PERMISSIONS, FULL_ACCESS_PERMISSIONS, normalizePermissions, normalizeServerAccess, UserAccessState, UserRole } from '../access-control.types';
import { ConfigService } from '@nestjs/config';
import { PendingEmailChange } from '../entities/pending-email-change.entity';
import { AuthMailService } from 'src/auth/auth-mail.service';
import { InstanceSettingsService } from 'src/settings/instance-settings.service';
import { RefreshToken } from 'src/auth/entities/refresh-token.entity';
import { ApiTokenPermissions, PayloadToken } from 'src/auth/models/token.model';

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(Users)
    private readonly usersRepo: Repository<Users>,
    @InjectRepository(Settings)
    private readonly settingsRepo: Repository<Settings>,
    @InjectRepository(UserInvitation)
    private readonly invitationsRepo: Repository<UserInvitation>,
    @InjectRepository(PendingEmailChange)
    private readonly pendingEmailChangesRepo: Repository<PendingEmailChange>,
    private readonly configService: ConfigService,
    private readonly authMailService: AuthMailService,
    private readonly instanceSettings: InstanceSettingsService,
  ) {}

  async getUsers(): Promise<Users[]> {
    return this.usersRepo.find();
  }

  async getUserById(id: number): Promise<Users> {
    return this.usersRepo.findOne({ where: { id } });
  }

  async getRequiredUserById(id: number): Promise<Users> {
    const user = await this.getUserById(id);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user;
  }

  // The actor for a request. For API tokens it is an in-memory copy narrowed to the token's
  // scope, re-intersected with the user's current access on every call; never save it.
  async getRequestUser(payload: PayloadToken): Promise<Users> {
    const user = await this.getRequiredUserById(payload.userId);
    const scope = payload.apiToken;
    const isAdmin = user.role === 'ADMIN';
    if (!scope || (isAdmin && scope.admin)) {
      return user;
    }

    const effective = isAdmin ? FULL_ACCESS_PERMISSIONS : normalizePermissions(user.permissions);
    const permissions = { ...DEFAULT_USER_PERMISSIONS };
    for (const key of Object.keys(scope.permissions ?? {}) as Array<keyof ApiTokenPermissions>) {
      permissions[key] = Boolean(effective[key] && scope.permissions[key]);
    }

    const userServers = normalizeServerAccess(user.serverAccess);
    const serverAccess = normalizeServerAccess(scope.serverAccess).filter((serverId) => isAdmin || effective.accessAllServers || userServers.includes(serverId));

    return Object.assign(new Users(), user, { role: 'USER', permissions, serverAccess });
  }

  async getUserByUsername(username: string): Promise<Users> {
    return this.usersRepo.findOne({ where: { username } });
  }

  async getUserByEmail(email: string): Promise<Users> {
    return this.usersRepo.findOne({ where: { email: this.normalizeEmail(email) } });
  }

  async getUserByUsernameOrEmail(identifier: string): Promise<Users> {
    const normalizedIdentifier = identifier.trim();
    const normalizedEmail = this.normalizeEmail(identifier);

    return this.usersRepo.findOne({
      where: [{ username: normalizedIdentifier }, { email: normalizedEmail }],
    });
  }

  async hasUsers(): Promise<boolean> {
    return (await this.usersRepo.count()) > 0;
  }

  async createUser(dto: CreateUsersDto, actorIsAdmin: boolean = false): Promise<Users> {
    await this.ensureUniqueEmail(dto.email);

    const hashedPassword = await bcrypt.hash(dto.password, 12);
    const user = this.usersRepo.create({
      ...dto,
      username: dto.username.trim(),
      email: dto.email ? this.normalizeEmail(dto.email) : null,
      emailVerified: actorIsAdmin,
      password: hashedPassword,
      role: 'USER',
      isActive: true,
      permissions: DEFAULT_USER_PERMISSIONS,
      serverAccess: [],
    });
    const savedUser = await this.usersRepo.save(user);
    const settings = this.settingsRepo.create({
      userId: savedUser.id,
    });
    await this.settingsRepo.save(settings);
    return savedUser;
  }

  async createInitialAdmin(dto: CreateUsersDto): Promise<Users> {
    if (await this.hasUsers()) {
      throw new ConflictException('Initial setup is already complete');
    }

    await this.ensureUniqueEmail(dto.email);

    const hashedPassword = await bcrypt.hash(dto.password, 12);
    const admin = this.usersRepo.create({
      username: dto.username.trim(),
      email: this.normalizeEmail(dto.email),
      emailVerified: true,
      password: hashedPassword,
      role: 'ADMIN',
      isActive: true,
      permissions: FULL_ACCESS_PERMISSIONS,
      serverAccess: [],
    });

    const savedAdmin = await this.usersRepo.save(admin);
    const settings = this.settingsRepo.create({
      userId: savedAdmin.id,
    });

    await this.settingsRepo.save(settings);

    return savedAdmin;
  }

  async findOrProvisionOidcUser(profile: { sub: string; email?: string | null; emailVerified?: boolean; username?: string | null }): Promise<Users> {
    const existingBySubject = await this.usersRepo.findOne({ where: { oidcSubject: profile.sub } });
    if (existingBySubject) {
      if (!existingBySubject.isActive) {
        throw new UnauthorizedException('User account is disabled');
      }
      return existingBySubject;
    }

    const normalizedEmail = this.normalizeEmail(profile.email);
    if (normalizedEmail) {
      const existingByEmail = await this.usersRepo.findOne({ where: { email: normalizedEmail } });
      if (existingByEmail) {
        if (!existingByEmail.isActive) {
          throw new UnauthorizedException('User account is disabled');
        }
        // The email only proves who is signing in when the provider verified it, and an account
        // already linked belongs to that identity: replacing it would hand the account over.
        if (!profile.emailVerified) {
          throw new UnauthorizedException('The identity provider did not verify the email of an existing account');
        }
        if (existingByEmail.oidcSubject) {
          throw new UnauthorizedException('The account is already linked to another single sign-on identity');
        }
        // Someone else may have signed up with this address and would keep their password.
        if (!this.isEmailVerified(existingByEmail)) {
          throw new UnauthorizedException('The email of the existing account was never confirmed in Minepanel');
        }
        existingByEmail.oidcSubject = profile.sub;
        return this.usersRepo.save(existingByEmail);
      }
    }

    const isFirstUser = !(await this.hasUsers());
    const username = await this.generateUniqueUsername(profile.username, profile.email, profile.sub);

    const user = this.usersRepo.create({
      username,
      email: profile.emailVerified ? normalizedEmail : null,
      emailVerified: true,
      password: null,
      oidcSubject: profile.sub,
      role: isFirstUser ? 'ADMIN' : 'USER',
      isActive: true,
      permissions: isFirstUser ? FULL_ACCESS_PERMISSIONS : DEFAULT_USER_PERMISSIONS,
      serverAccess: [],
    });

    const savedUser = await this.usersRepo.save(user);
    const settings = this.settingsRepo.create({ userId: savedUser.id });
    await this.settingsRepo.save(settings);

    return savedUser;
  }

  private async generateUniqueUsername(preferred?: string | null, email?: string | null, sub?: string): Promise<string> {
    const base = (preferred?.trim() || email?.split('@')[0]?.trim() || `user-${sub?.slice(0, 8)}`).replace(/\s+/g, '-');

    let candidate = base;
    let suffix = 1;
    while (await this.usersRepo.findOne({ where: { username: candidate } })) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }

    return candidate;
  }

  async updateUserByUsername(username: string, dto: UpdateUsersDto, actorIsAdmin: boolean = false): Promise<Users> {
    const user = await this.usersRepo.findOne({ where: { username } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    this.assertCanEditUser(user, actorIsAdmin);
    await this.ensureUniqueEmail(dto.email, user.id);
    delete dto.password;
    Object.assign(user, {
      ...dto,
      email: dto.email === undefined ? user.email : this.normalizeEmail(dto.email),
      emailVerified: this.emailVerifiedAfterEdit(user, dto.email, actorIsAdmin),
    });
    return this.usersRepo.save(user);
  }

  async updateUser(id: number, dto: UpdateUsersDto, actorIsAdmin: boolean = false): Promise<Users> {
    const user = await this.usersRepo.findOne({ where: { id } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    this.assertCanEditUser(user, actorIsAdmin);
    await this.ensureUniqueEmail(dto.email, user.id);
    delete dto.password;
    Object.assign(user, {
      ...dto,
      email: dto.email === undefined ? user.email : this.normalizeEmail(dto.email),
      emailVerified: this.emailVerifiedAfterEdit(user, dto.email, actorIsAdmin),
    });
    return this.usersRepo.save(user);
  }

  // Only an admin vouches for an address: a delegate could claim someone else's for themselves.
  private emailVerifiedAfterEdit(user: Users, email: string | null | undefined, actorIsAdmin: boolean): boolean | null {
    if (email === undefined) return user.emailVerified;
    if (actorIsAdmin) return true;
    return this.normalizeEmail(email) === user.email ? user.emailVerified : false;
  }

  // A delegate that could rewrite an admin's email would take the account over
  // through the password reset flow.
  private assertCanEditUser(user: Users, actorIsAdmin: boolean): void {
    if (user.role === 'ADMIN' && !actorIsAdmin) {
      throw new ForbiddenException('Only admins can edit admin accounts');
    }
  }

  async updateUserRole(id: number, role: UserRole): Promise<Users> {
    const user = await this.getRequiredUserById(id);
    if (user.role === role) {
      return user;
    }

    if (role === 'USER') {
      await this.assertDemotionKeepsPanelReachable(user);
    }

    user.role = role;
    // Admins bypass the stored permission set, so it only matters again once the
    // account goes back to USER. Reset it instead of leaving stale grants behind.
    user.permissions = role === 'ADMIN' ? FULL_ACCESS_PERMISSIONS : DEFAULT_USER_PERMISSIONS;
    user.serverAccess = [];

    return this.usersRepo.save(user);
  }

  // A panel with no reachable admin cannot be recovered from the UI at all, so
  // the last one standing is never allowed to lose the role.
  private async assertDemotionKeepsPanelReachable(user: Users): Promise<void> {
    const remaining = (await this.getActiveAdmins()).filter((admin) => admin.id !== user.id);

    if (remaining.length === 0) {
      throw new BadRequestException('The panel must keep at least one active admin');
    }

    const oidc = await this.instanceSettings.getOidc();
    if (oidc.enabled && oidc.disablePasswordLogin && !remaining.some((admin) => this.canSignInWithSso(admin))) {
      throw new BadRequestException('Password login is disabled, so at least one admin must be able to sign in through single sign-on');
    }
  }

  async hasSsoCapableAdmin(): Promise<boolean> {
    return (await this.getActiveAdmins()).some((admin) => this.canSignInWithSso(admin));
  }

  private getActiveAdmins(): Promise<Users[]> {
    return this.usersRepo.find({ where: { role: 'ADMIN', isActive: true } });
  }

  // Only a linked subject counts. Matching by email happens on the first SSO
  // login and depends on the provider returning the very same address, which
  // cannot be checked from here.
  private canSignInWithSso(user: Users): boolean {
    return !!user.oidcSubject;
  }

  async updateUserAccess(id: number, dto: UpdateUserAccessDto, actorIsAdmin: boolean = false): Promise<Users> {
    const user = await this.getRequiredUserById(id);

    if (user.role === 'ADMIN') {
      throw new BadRequestException('Admin access cannot be modified');
    }

    if (dto.isActive !== undefined) {
      user.isActive = dto.isActive;
    }

    if (dto.permissions) {
      const stored = normalizePermissions(user.permissions);
      const permissions = applyAdminGrantedPermissions(normalizePermissions({ ...user.permissions, ...dto.permissions }), stored, actorIsAdmin);
      user.permissions = permissions;
      user.serverAccess = permissions.accessAllServers ? [] : normalizeServerAccess(dto.serverAccess ?? user.serverAccess);
    } else if (dto.serverAccess) {
      const permissions = normalizePermissions(user.permissions);
      user.permissions = permissions;
      user.serverAccess = permissions.accessAllServers ? [] : normalizeServerAccess(dto.serverAccess);
    }

    return this.usersRepo.save(user);
  }

  async updateProfile(userId: number, dto: UpdateProfileDto): Promise<Users> {
    const user = await this.usersRepo.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    await this.ensureUniqueEmail(dto.email, user.id);
    user.email = this.normalizeEmail(dto.email);

    return this.usersRepo.save(user);
  }

  async requestEmailChange(userId: number, dto: UpdateProfileDto): Promise<{ requiresConfirmation: boolean; pendingEmail?: string; user?: Users }> {
    const user = await this.getRequiredUserById(userId);
    const nextEmail = this.normalizeEmail(dto.email);

    if (!nextEmail) {
      throw new BadRequestException('Email is required');
    }

    await this.ensureUniqueEmail(nextEmail, user.id);

    if (user.email === nextEmail && this.isEmailVerified(user)) {
      return { requiresConfirmation: false, user };
    }

    if (!(await this.authMailService.isConfigured())) {
      // An unconfirmed address would be linked to whoever signs in through SSO with it
      // first, so without mail to confirm it only an admin can set an email.
      if (user.role !== 'ADMIN') {
        throw new BadRequestException('Email changes need SMTP to confirm the new address; ask an admin to change it');
      }
      user.email = nextEmail;
      user.emailVerified = true;
      return {
        requiresConfirmation: false,
        user: await this.usersRepo.save(user),
      };
    }

    const code = this.generateConfirmationCode();
    const pendingChange = this.pendingEmailChangesRepo.create({
      userId: user.id,
      newEmail: nextEmail,
      codeHash: this.hashToken(code),
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
      usedAt: null,
    });

    await this.pendingEmailChangesRepo.update({ userId: user.id, usedAt: IsNull() }, { usedAt: new Date() });
    const savedChange = await this.pendingEmailChangesRepo.save(pendingChange);

    try {
      await this.authMailService.sendEmailChangeCodeEmail(nextEmail, user.username, code);
    } catch {
      await this.pendingEmailChangesRepo.delete(savedChange.id);
      throw new InternalServerErrorException('Unable to send email change confirmation');
    }

    return {
      requiresConfirmation: true,
      pendingEmail: nextEmail,
    };
  }

  async confirmEmailChange(userId: number, code: string): Promise<Users> {
    const pendingChange = await this.pendingEmailChangesRepo.findOne({
      where: { userId, usedAt: IsNull() },
      order: { createdAt: 'DESC' },
    });

    if (!pendingChange || pendingChange.expiresAt < new Date()) {
      throw new BadRequestException('Invalid or expired email confirmation code');
    }

    if (pendingChange.codeHash !== this.hashToken(code.trim())) {
      throw new BadRequestException('Invalid or expired email confirmation code');
    }

    const user = await this.getRequiredUserById(userId);
    await this.ensureUniqueEmail(pendingChange.newEmail, user.id);
    user.email = pendingChange.newEmail;
    user.emailVerified = true;

    const updatedUser = await this.usersRepo.save(user);
    pendingChange.usedAt = new Date();
    await this.pendingEmailChangesRepo.save(pendingChange);

    return updatedUser;
  }

  async deleteUser(id: number): Promise<void> {
    const user = await this.usersRepo.findOne({ where: { id } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    if (user.role === 'ADMIN') {
      throw new BadRequestException('Admin user cannot be deleted');
    }
    await this.usersRepo.delete(id);
  }

  async getUserAccessState(userId: number): Promise<UserAccessState> {
    const user = await this.getRequiredUserById(userId);

    return this.buildUserAccessState(user);
  }

  async getActiveInvitations(): Promise<UserInvitation[]> {
    const now = new Date();
    const invitations = await this.invitationsRepo.find({
      where: { usedAt: IsNull() },
      order: { createdAt: 'DESC' },
    });

    const validInvitations = invitations.filter((invitation) => invitation.expiresAt > now);
    const emails = validInvitations.map((invitation) => invitation.email).filter((email): email is string => !!email);
    const registeredUsers = emails.length === 0 ? [] : await this.usersRepo.find({ where: emails.map((email) => ({ email })) });
    const registeredEmails = new Set(registeredUsers.map((user) => user.email).filter((email): email is string => !!email));
    const staleInvitations = validInvitations.filter((invitation) => invitation.email && registeredEmails.has(invitation.email));

    if (staleInvitations.length > 0) {
      const usedAt = new Date();
      await this.invitationsRepo.update(staleInvitations.map((invitation) => invitation.id), { usedAt });
    }

    return validInvitations.filter((invitation) => !invitation.email || !registeredEmails.has(invitation.email));
  }

  async createInvitation(dto: CreateUserInvitationDto, actorIsAdmin: boolean = false): Promise<{ invitation: UserInvitation; token: string; inviteUrl: string }> {
    const normalizedEmail = this.normalizeEmail(dto.email);
    await this.ensureUniqueEmail(normalizedEmail);

    if (normalizedEmail) {
      await this.invalidatePendingInvitationsForEmail(normalizedEmail);
    }

    const permissions = applyAdminGrantedPermissions(normalizePermissions(dto.permissions), DEFAULT_USER_PERMISSIONS, actorIsAdmin);
    const token = randomBytes(32).toString('hex');
    const invitation = this.invitationsRepo.create({
      tokenHash: this.hashToken(token),
      email: normalizedEmail,
      emailVerified: actorIsAdmin && !!normalizedEmail,
      role: 'USER',
      permissions,
      serverAccess: permissions.accessAllServers ? [] : normalizeServerAccess(dto.serverAccess),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      usedAt: null,
    });

    const savedInvitation = await this.invitationsRepo.save(invitation);

    return {
      invitation: savedInvitation,
      token,
      inviteUrl: this.buildInvitationUrl(token),
    };
  }

  async getInvitationByToken(token: string): Promise<UserInvitation> {
    const invitation = await this.invitationsRepo.findOne({ where: { tokenHash: this.hashToken(token) } });
    if (!invitation || invitation.usedAt || invitation.expiresAt < new Date()) {
      throw new BadRequestException('Invalid or expired invitation');
    }

    return invitation;
  }

  async acceptInvitation(token: string, dto: CreateUsersDto): Promise<Users> {
    const invitation = await this.getInvitationByToken(token);
    await this.ensureUniqueEmail(invitation.email ?? dto.email);

    const hashedPassword = await bcrypt.hash(dto.password, 12);
    const user = this.usersRepo.create({
      username: dto.username.trim(),
      email: invitation.email ?? this.normalizeEmail(dto.email),
      emailVerified: invitation.emailVerified,
      password: hashedPassword,
      role: invitation.role,
      isActive: true,
      permissions: normalizePermissions(invitation.permissions),
      serverAccess: normalizeServerAccess(invitation.serverAccess),
    });

    const savedUser = await this.usersRepo.save(user);
    const settings = this.settingsRepo.create({
      userId: savedUser.id,
    });

    await this.settingsRepo.save(settings);
    invitation.usedAt = new Date();
    await this.invitationsRepo.save(invitation);

    return savedUser;
  }

  async getInvitationLink(id: number, actorIsAdmin: boolean = false): Promise<string> {
    const invitation = await this.invitationsRepo.findOne({ where: { id, usedAt: IsNull() } });

    if (!invitation || invitation.expiresAt < new Date()) {
      throw new NotFoundException('Invitation not found');
    }

    if (!actorIsAdmin && ADMIN_GRANTED_PERMISSIONS.some((permission) => invitation.permissions?.[permission])) {
      throw new ForbiddenException('Only admins can share invitations that grant admin-only permissions');
    }

    if (invitation.email) {
      const existingUser = await this.usersRepo.findOne({ where: { email: invitation.email } });
      if (existingUser) {
        invitation.usedAt = new Date();
        await this.invitationsRepo.save(invitation);
        throw new NotFoundException('Invitation not found');
      }
    }

    const token = randomBytes(32).toString('hex');
    invitation.tokenHash = this.hashToken(token);
    if (!actorIsAdmin) invitation.emailVerified = false;
    await this.invitationsRepo.save(invitation);

    return this.buildInvitationUrl(token);
  }

  buildUserAccessState(user: Users): UserAccessState {
    if (user.role === 'ADMIN') {
      return {
        permissions: FULL_ACCESS_PERMISSIONS,
        serverAccess: [],
      };
    }

    const permissions = normalizePermissions(user.permissions);

    return {
      permissions,
      serverAccess: permissions.accessAllServers ? [] : normalizeServerAccess(user.serverAccess),
    };
  }

  serializeUser(user: Users) {
    return {
      ...instanceToPlain(user),
      access: this.buildUserAccessState(user),
    };
  }

  async changePassword(userId: number, dto: ChangePasswordDto, currentRefreshToken?: string): Promise<{ message: string }> {
    const user = await this.usersRepo.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (!user.password) {
      throw new BadRequestException('This account uses single sign-on and has no password');
    }

    const isPasswordValid = await bcrypt.compare(dto.currentPassword, user.password);
    if (!isPasswordValid) {
      throw new UnauthorizedException('Current password is incorrect');
    }

    user.password = await bcrypt.hash(dto.newPassword, 12);
    await this.usersRepo.save(user);
    // A new password has to end every other session a leaked refresh token could keep alive.
    const keep = currentRefreshToken ? { token: Not(this.hashToken(currentRefreshToken)) } : {};
    await this.usersRepo.manager.update(RefreshToken, { userId, revoked: false, ...keep }, { revoked: true });

    return { message: 'Password changed successfully' };
  }

  // Admins from before the column are trusted, so the update cannot lock anyone out of the panel.
  private isEmailVerified(user: Users): boolean {
    return user.emailVerified ?? user.role === 'ADMIN';
  }

  private normalizeEmail(email?: string | null): string | null {
    if (!email) {
      return null;
    }

    return email.trim().toLowerCase();
  }

  private async ensureUniqueEmail(email?: string | null, excludeUserId?: number): Promise<void> {
    const normalizedEmail = this.normalizeEmail(email);
    if (!normalizedEmail) {
      return;
    }

    const existingUser = await this.usersRepo.findOne({ where: { email: normalizedEmail } });
    if (existingUser && existingUser.id !== excludeUserId) {
      throw new ConflictException('Email is already in use');
    }
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private generateConfirmationCode(): string {
    return String(100000 + Math.floor(Math.random() * 900000));
  }

  private async invalidatePendingInvitationsForEmail(email: string): Promise<void> {
    await this.invitationsRepo
      .createQueryBuilder()
      .update(UserInvitation)
      .set({ usedAt: new Date() })
      .where('email = :email', { email })
      .andWhere('usedAt IS NULL')
      .execute();
  }

  private buildInvitationUrl(token: string): string {
    const frontendUrl = this.configService.get<string>('frontendUrl');
    if (!frontendUrl) {
      throw new BadRequestException('FRONTEND_URL is not configured');
    }

    const url = new URL(frontendUrl);
    url.searchParams.set('inviteToken', token);

    return url.toString();
  }
}
