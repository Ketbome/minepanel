import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

export type DeliveryStatus = 'pending' | 'delivered' | 'unconfirmed' | 'blocked';

@Entity('item_deliveries')
@Index(['serverId', 'status'])
@Index(['serverId', 'player', 'createdAt'])
export class ItemDelivery {
  @PrimaryColumn({ type: 'text' }) id: string;
  @Column() serverId: string;
  @Column() userId: number;
  @Column({ collation: 'NOCASE' }) player: string;
  @Column() item: string;
  @Column() count: number;
  @Column() command: string;
  @Column({ type: 'text', default: 'pending' }) status: DeliveryStatus;
  @CreateDateColumn() createdAt: Date;
}
