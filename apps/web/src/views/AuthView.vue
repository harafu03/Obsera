<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, message } from '../api/client'
import { useSession } from '../stores/session'

const route = useRoute()
const router = useRouter()
const session = useSession()
const register = computed(() => route.name === 'register')
const email = ref('')
const password = ref('')
const passwordConfirmation = ref('')
const phoneNumber = ref('')
const error = ref('')
const busy = ref(false)

async function submit() {
  error.value = ''
  if (register.value && password.value !== passwordConfirmation.value) {
    error.value = '비밀번호가 일치하지 않습니다.'
    return
  }
  busy.value = true
  try {
    if (register.value) {
      await api.post('/auth/register', {
        email: email.value,
        password: password.value,
        passwordConfirmation: passwordConfirmation.value,
        phoneNumber: phoneNumber.value,
      })
    }
    await session.login(email.value, password.value)
    await router.push('/')
  } catch (cause) {
    error.value = message(cause)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="auth-shell">
    <section class="auth-card panel">
      <div class="brand"><span class="brand-mark">O</span> Obsera</div>
      <h1>{{ register ? '계정 만들기' : '로그인' }}</h1>
      <form class="stack" @submit.prevent="submit">
        <label>이메일<input v-model="email" type="email" required maxlength="254" autocomplete="email" /></label>
        <label>비밀번호<input v-model="password" type="password" required maxlength="128"
          :minlength="register ? 9 : 1" :autocomplete="register ? 'new-password' : 'current-password'" /></label>
        <template v-if="register">
          <p class="muted">비밀번호는 최소 9자여야 합니다.</p>
          <label>비밀번호 확인<input v-model="passwordConfirmation" type="password" required minlength="9"
            maxlength="128" autocomplete="new-password" /></label>
          <label>전화번호<input v-model.trim="phoneNumber" type="tel" required maxlength="32" autocomplete="tel" /></label>
        </template>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <button class="primary" :disabled="busy">{{ register ? '가입하기' : '로그인' }}</button>
      </form>
      <RouterLink :to="register ? '/login' : '/register'">{{ register ? '로그인으로 이동' : '새 계정 만들기' }}</RouterLink>
    </section>
  </main>
</template>
