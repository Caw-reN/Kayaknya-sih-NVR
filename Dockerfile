# Stage 1: Build React TypeScript Dashboard
FROM node:22-alpine AS web-builder
WORKDIR /app/web
COPY web/package*.json ./
RUN npm install
COPY web/ ./
RUN npm run build

# Stage 2: Build Go NVR Server Binary (Pure Go SQLite, CGO_ENABLED=0)
FROM golang:1.26-alpine AS go-builder
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ ./cmd/
COPY internal/ ./internal/
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /app/nvr ./cmd/nvr

# Stage 3: Lightweight Runtime Image with FFmpeg
FROM alpine:3.20
RUN apk add --no-cache ffmpeg ca-certificates tzdata
WORKDIR /app
COPY --from=go-builder /app/nvr /app/nvr
COPY --from=web-builder /app/web/dist /app/web/dist

RUN mkdir -p /app/data /app/storage /app/configs

ENV NVR_PORT=8080
ENV NVR_DB_PATH=/app/data/nvr.db
ENV NVR_STORAGE_PATH=/app/storage
ENV NVR_GO2RTC_CONFIG=/app/configs/go2rtc.yaml

EXPOSE 8080
CMD ["/app/nvr"]

