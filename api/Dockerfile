FROM node:20-alpine

WORKDIR /app

RUN npm init -y && npm install express mysql2 axios

COPY server.js .
COPY data.json .

EXPOSE 3000

CMD ["node", "server.js"]
