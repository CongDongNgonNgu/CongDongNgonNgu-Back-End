import { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/app.setup";

describe("foundation API", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("redirects the API hostname root to its versioned health endpoint", async () => {
    await request(app.getHttpServer())
      .get("/")
      .expect(302)
      .expect("Location", "/api/v1/health")
      .expect("X-Content-Type-Options", "nosniff");
  });

  it("keeps the root redirect on this API origin regardless of query input", async () => {
    await request(app.getHttpServer())
      .get("/?next=https%3A%2F%2Fexample.invalid")
      .expect(302)
      .expect("Location", "/api/v1/health");
  });

  it("serves a versioned health response", async () => {
    await request(app.getHttpServer())
      .get("/api/v1/health")
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          success: true,
          data: { status: "ok", service: "congdongngonngu-backend", environment: "test" },
        });
      });
  });

  it("does not expose an LMS route in the foundation", async () => {
    await request(app.getHttpServer())
      .get("/api/v1/courses")
      .expect(404);
  });

  it("protects the learner progress projection", async () => {
    await request(app.getHttpServer())
      .get("/api/v1/learning/progress")
      .expect(401);
  });
});
