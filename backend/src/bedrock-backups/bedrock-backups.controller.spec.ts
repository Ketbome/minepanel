import { BedrockBackupsController } from './bedrock-backups.controller';
import { AccessControlService } from 'src/users/services/access-control.service';
import { DEFAULT_USER_PERMISSIONS } from 'src/users/access-control.types';

describe('Bedrock backup authorization', () => {
  it('checks the effective server and file permissions before each operation', async () => {
    const actor = { role: 'USER', permissions: { ...DEFAULT_USER_PERMISSIONS, accessAllServers: false, viewServerFiles: true }, serverAccess: ['srv'] };
    const backups = { create: jest.fn().mockResolvedValue({ id: 'snapshot' }), list: jest.fn(), restore: jest.fn().mockResolvedValue({ success: true }) };
    const users = { getRequestUser: jest.fn().mockResolvedValue(actor) };
    const audit = { record: jest.fn() };
    const controller = new BedrockBackupsController(backups as any, users as any, new AccessControlService(), audit as any);
    const req = { user: { apiToken: { readOnly: false } } } as any;
    await controller.list(req, 'srv');
    await expect(controller.list(req, 'other')).rejects.toThrow();
    await expect(controller.create(req, 'srv')).rejects.toThrow();
    await expect(controller.restore(req, 'srv', 'snapshot')).rejects.toThrow();
    expect(backups.restore).not.toHaveBeenCalled();
    actor.permissions.viewServerFiles = false;
    actor.permissions.useServerFiles = true;
    await controller.list(req, 'srv');
    await controller.create(req, 'srv');
    await expect(controller.restore(req, 'srv', 'snapshot')).rejects.toThrow();
    expect(backups.restore).not.toHaveBeenCalled();
    actor.role = 'ADMIN';
    await controller.restore(req, 'srv', 'snapshot');
    expect(audit.record).toHaveBeenCalledTimes(2);
    expect(users.getRequestUser).toHaveBeenCalledWith(req.user);
  });
});
