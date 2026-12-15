import { Controller, Get, Redirect } from "@nestjs/common";

@Controller()
export class ApiRootController {
  @Get()
  @Redirect("/api/v1/health", 302)
  index(): void {}
}
