import express from 'express'

const router = express.Router()

router.get('/', (req, res) => {
  res.render('cookies.html')
})

export default router
