FROM node:24-alpine

ENV TZ=Asia/Shanghai \
    NODE_ENV=production \
    PORT=8090

WORKDIR /app

COPY package.json server.js ./
COPY static ./static

RUN mkdir -p /app/data

EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8090) + '/api/config').then(function (r) { process.exit(r.ok ? 0 : 1); }).catch(function () { process.exit(1); })"

CMD ["node", "server.js", "--host", "0.0.0.0", "--port", "8090"]