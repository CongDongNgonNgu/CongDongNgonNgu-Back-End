import { randomBytes } from "node:crypto";
import { parseSwaggerConfig } from "./swagger.config";
const password = () => randomBytes(32).toString("base64url");
describe("Swagger configuration", () => {
  it("opens Production read-only docs by default, leaving TEST opt-in", () => {
    expect(parseSwaggerConfig({}, "production")).toEqual({
      enabled: true,
      publicReadOnly: true,
      trustLoopbackProxy: false,
    });
    expect(parseSwaggerConfig({ SWAGGER_ENABLED: "true" }, "test")).toEqual({
      enabled: true,
      publicReadOnly: true,
      trustLoopbackProxy: false,
    });
  });
  it.each(["yes", "1", "TRUE", ""])(
    "rejects invalid enable flag %p",
    (SWAGGER_ENABLED) => {
      expect(() =>
        parseSwaggerConfig({ SWAGGER_ENABLED }, "production"),
      ).toThrow("SWAGGER_ENABLED");
    },
  );
  it("fails closed when authenticated mode lacks both credentials", () => {
    for (const fields of [
      {},
      { SWAGGER_USERNAME: "reader" },
      { SWAGGER_PASSWORD: password() },
    ])
      expect(() =>
        parseSwaggerConfig(
          { SWAGGER_ENABLED: "true", SWAGGER_ACCESS: "authenticated", ...fields },
          "production",
        ),
      ).toThrow("Swagger documentation credentials");
  });
  it("rejects partial TEST credentials, weak passwords and invalid usernames", () => {
    for (const fields of [
      { SWAGGER_USERNAME: "reader" },
      { SWAGGER_USERNAME: "reader", SWAGGER_PASSWORD: "short" },
      { SWAGGER_USERNAME: "reader:other", SWAGGER_PASSWORD: password() },
    ])
      expect(() =>
        parseSwaggerConfig({ SWAGGER_ENABLED: "true", ...fields }, "test"),
      ).toThrow("Swagger documentation credentials");
  });
  it("rejects reused application secrets and database passwords", () => {
    for (const name of [
      "JWT_ACCESS_SECRET",
      "JWT_REFRESH_SECRET",
      "SESSION_SECRET",
    ]) {
      const secret = password();
      expect(() =>
        parseSwaggerConfig(
          {
            SWAGGER_ENABLED: "true",
            SWAGGER_USERNAME: "reader",
            SWAGGER_PASSWORD: secret,
            [name]: secret,
          },
          "production",
        ),
      ).toThrow("separate");
    }
    const secret = password();
    expect(() =>
      parseSwaggerConfig(
        {
          SWAGGER_ENABLED: "true",
          SWAGGER_USERNAME: "reader",
          SWAGGER_PASSWORD: secret,
          DATABASE_URL: "postgresql://test:" + secret + "@localhost/test",
        },
        "production",
      ),
    ).toThrow("separate");
  });
  it("rejects application or database secrets reused as the documentation username", () => {
    const secret = password();
    for (const field of [
      "JWT_ACCESS_SECRET",
      "JWT_REFRESH_SECRET",
      "SESSION_SECRET",
    ]) {
      expect(() =>
        parseSwaggerConfig(
          {
            SWAGGER_ENABLED: "true",
            SWAGGER_USERNAME: secret,
            SWAGGER_PASSWORD: password(),
            [field]: secret,
          },
          "production",
        ),
      ).toThrow("separate");
    }
    expect(() =>
      parseSwaggerConfig(
        {
          SWAGGER_ENABLED: "true",
          SWAGGER_USERNAME: secret,
          SWAGGER_PASSWORD: password(),
          DATABASE_URL: "postgresql://test:" + secret + "@localhost/test",
        },
        "production",
      ),
    ).toThrow("separate");
  });
  it("accepts independent credentials and only explicit loopback proxy trust", () => {
    const secret = password();
    expect(
      parseSwaggerConfig(
        {
          SWAGGER_ENABLED: "true",
          SWAGGER_USERNAME: "reader",
          SWAGGER_PASSWORD: secret,
          SWAGGER_TRUST_PROXY: "loopback",
        },
        "production",
      ),
    ).toMatchObject({
      enabled: true,
      username: "reader",
      password: secret,
      trustLoopbackProxy: true,
    });
    expect(() =>
      parseSwaggerConfig(
        { SWAGGER_ENABLED: "true", SWAGGER_TRUST_PROXY: "true" },
        "test",
      ),
    ).toThrow("SWAGGER_TRUST_PROXY");
  });
});

it('keeps TEST opt-in and honors the explicit Production disable switch', () => {
  const disabled = { enabled: false, trustLoopbackProxy: false };
  expect(parseSwaggerConfig({}, 'test')).toEqual(disabled);
  expect(parseSwaggerConfig({ SWAGGER_ENABLED: 'false' }, 'production')).toEqual(disabled);
});
it('rejects unknown documentation access modes rather than guessing public access', () => {
  expect(() => parseSwaggerConfig({ SWAGGER_ENABLED: 'true', SWAGGER_ACCESS: 'unknown' }, 'production')).toThrow('SWAGGER_ACCESS');
});
