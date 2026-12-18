import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Observable, Subject } from 'rxjs';
import { ContainerEvent, docker } from 'src/common/docker/docker-api';
import { ServerManagementService, ServerStatus } from './server-management.service';

export interface StatusChange {
  serverId: string;
  status: ServerStatus;
}

const COALESCE_MS = 100;
const MIN_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
// A connection that lived this long was healthy, so the next failure starts the backoff over.
const STABLE_MS = 60_000;

// One Docker events subscription shared by every open status stream. It only exists while
// someone listens, and the status itself always comes from getServerStatus, so the mapping of
// container states stays in one place.
@Injectable()
export class ServerStatusEventsService implements OnModuleDestroy {
  private readonly logger = new Logger(ServerStatusEventsService.name);
  private readonly subject = new Subject<StatusChange>();
  private readonly last = new Map<string, ServerStatus>();
  private readonly pending = new Map<string, NodeJS.Timeout>();
  private listeners = 0;
  private controller?: AbortController;

  constructor(private readonly management: ServerManagementService) {}

  changes(): Observable<StatusChange> {
    return new Observable<StatusChange>((subscriber) => {
      const subscription = this.subject.subscribe(subscriber);
      if (this.listeners++ === 0) this.start();
      return () => {
        subscription.unsubscribe();
        if (--this.listeners === 0) this.stop();
      };
    });
  }

  onModuleDestroy() {
    this.stop();
  }

  private start() {
    const controller = new AbortController();
    this.controller = controller;
    void this.run(controller.signal);
  }

  private stop() {
    this.controller?.abort();
    this.controller = undefined;
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    this.last.clear();
  }

  private async run(signal: AbortSignal) {
    let delay = MIN_RETRY_MS;
    while (!signal.aborted) {
      const connectedAt = Date.now();
      try {
        const listening = docker.events((event) => this.onEvent(event, signal), signal);
        // Subscribed first, then read: a change between the two still arrives as an event.
        await this.resync(signal);
        await listening;
      } catch (error) {
        if (signal.aborted) return;
        this.logger.warn(`Docker events stream failed: ${(error as Error).message}`);
      }
      if (signal.aborted) return;
      if (Date.now() - connectedAt > STABLE_MS) delay = MIN_RETRY_MS;
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, MAX_RETRY_MS);
    }
  }

  // Events can be missed while the stream is down, so every (re)connect compares all statuses.
  private async resync(signal: AbortSignal) {
    const statuses = await this.management.getAllServersStatus();
    if (signal.aborted) return;
    for (const [serverId, status] of Object.entries(statuses)) this.publish(serverId, status);
  }

  private onEvent(event: ContainerEvent, signal: AbortSignal) {
    void this.management
      .findServerForContainer(event.Actor.Attributes ?? {})
      .then((serverId) => {
        if (!serverId || signal.aborted) return;
        if (event.Action === 'create' || event.Action === 'destroy') this.management.forgetContainer(serverId);
        // compose down/up fires several events in a row; read the status once they settle.
        clearTimeout(this.pending.get(serverId));
        this.pending.set(
          serverId,
          setTimeout(() => {
            this.pending.delete(serverId);
            void this.refresh(serverId, signal);
          }, COALESCE_MS),
        );
      })
      .catch((error) => this.logger.debug(`Ignoring container event: ${(error as Error).message}`));
  }

  private async refresh(serverId: string, signal: AbortSignal) {
    const status = await this.management.getServerStatus(serverId);
    if (!signal.aborted) this.publish(serverId, status);
  }

  // The first resync announces every server too: a change between a client's snapshot and
  // that resync would otherwise never reach it. Clients ignore repeated values.
  private publish(serverId: string, status: ServerStatus) {
    if (this.last.get(serverId) === status) return;
    this.last.set(serverId, status);
    this.subject.next({ serverId, status });
  }
}
