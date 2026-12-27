import 'dotenv/config'
import http from 'http'
import mongoose from 'mongoose'
import { app } from './src/app.js'
import { initSocketServer } from './src/utils/socket.js'

const PORT = process.env.PORT || 3000
const server = http.createServer(app)
initSocketServer(server)

mongoose.connect(process.env.MONGODB_URI)
  .then(() => {
    console.log('connected to DB')
    server.listen(PORT, () => {
      console.log(`Server running on port http://localhost:${PORT}/api/v1/healthcheck`)
    })
  })
  .catch((err) => {
    console.log("MongoDB connection failed:", err)
    process.exit(1)
  })