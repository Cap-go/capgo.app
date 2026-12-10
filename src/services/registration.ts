import { invokeCapgoApi } from './capgoApi'

interface RegistrationResult {
  user: { id: string }
  session: { access_token: string, refresh_token: string }
  passwordless?: boolean
}

export async function registerAccount(email: string, password?: string, captchaToken?: string, optForNewsletters = false): Promise<RegistrationResult> {
  const { data, error } = await invokeCapgoApi<RegistrationResult>('auth/register', {
    method: 'POST',
    allowAnonymous: true,
    body: {
      email,
      ...(password !== undefined ? { password } : { passwordless: true }),
      ...(captchaToken ? { captcha_token: captchaToken } : {}),
      opt_for_newsletters: optForNewsletters,
    },
  })
  if (error)
    throw error
  if (!data?.user?.id || !data.session?.access_token || !data.session?.refresh_token)
    throw new Error('Registration returned an incomplete session')
  return data
}
