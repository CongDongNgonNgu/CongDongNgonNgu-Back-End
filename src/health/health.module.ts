import { Module } from "@nestjs/common";
import { HealthController } from "./health.controller";
import { ApiRootController } from "./api-root.controller";

@Module({ controllers: [HealthController, ApiRootController] })
export class HealthModule {}
