export class SubscriptionPlanChangedEvent {
  constructor(
    public readonly businessId: string,
    public readonly userId: string,
    public readonly previousPlan: string,
    public readonly newPlan: string,
    public readonly isUpgrade: boolean,
  ) {}
}
