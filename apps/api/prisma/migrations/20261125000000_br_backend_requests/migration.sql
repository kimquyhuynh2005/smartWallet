-- BR-06: cancel Premium at the end of the paid period (the subscription stays ACTIVE until current_period_end)
ALTER TABLE "subscriptions" ADD COLUMN "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false;

-- BR-18: pause / resume a recurring rule; the generator only picks active rules
ALTER TABLE "recurring_rules" ADD COLUMN "is_active" BOOLEAN NOT NULL DEFAULT true;
