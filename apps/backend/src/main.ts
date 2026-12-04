import "dotenv/config";
import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import express from "express";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { AppModule } from "./app.module";
import { getConfig } from "./config";

async function bootstrap(): Promise<void> {
  const config = getConfig();
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  app.getHttpAdapter().getInstance().disable("x-powered-by");
  app.use(
    (_: unknown, response: import("express").Response, next: () => void) => {
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("Referrer-Policy", "no-referrer");
      response.setHeader("X-Frame-Options", "DENY");
      next();
    },
  );
  app.enableShutdownHooks();
  app.setGlobalPrefix("api/v1");
  app.enableCors({
    origin:
      config.NODE_ENV === "production"
        ? config.FRONTEND_ORIGIN
        : [config.FRONTEND_ORIGIN, "http://127.0.0.1:5173"],
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Authorization", "Content-Type", "Accept"],
    maxAge: 600,
  });
  app.use(express.json({ limit: "1mb" }));

  if (config.NODE_ENV !== "production") {
    const docs = new DocumentBuilder()
      .setTitle("Omi API")
      .setVersion("1.0")
      .addBearerAuth()
      .build();
    SwaggerModule.setup(
      "api/docs",
      app,
      SwaggerModule.createDocument(app, docs),
    );
  }

  await app.listen(config.API_PORT, config.API_HOST);
}

void bootstrap();
