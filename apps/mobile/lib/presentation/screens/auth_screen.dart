import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../../data/remote/firebase/social_sign_in.dart';
import '../widgets/aro_ui.dart';
import '../widgets/terms_sheet.dart';
import '../widgets/geo_mesh_background.dart';

/// Log in / Sign up (docs/ARO_PLATFORM_PLAN.md step 1.3): email and password, or Google, Apple, Microsoft and GitHub,
/// all through Firebase Auth (docs/SIGN_IN.md).
class AuthScreen extends ConsumerStatefulWidget {
  final bool startWithSignUp;
  const AuthScreen({super.key, this.startWithSignUp = false});

  @override
  ConsumerState<AuthScreen> createState() => _AuthScreenState();
}

class _AuthScreenState extends ConsumerState<AuthScreen> {
  final _emailController = TextEditingController();
  final _passwordController = TextEditingController();
  late bool _isRegistering = widget.startWithSignUp;
  bool _isLoading = false;
  bool _obscurePassword = true;
  String? _errorMessage;
  SocialProvider? _socialBusy;

  @override
  void dispose() {
    _emailController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final email = _emailController.text.trim();
    if (email.isEmpty || _passwordController.text.isEmpty) {
      setState(() => _errorMessage = 'Enter your email and password.');
      return;
    }
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });
    final firebaseService = ref.read(firebaseServiceProvider);
    try {
      if (_isRegistering) {
        await firebaseService.registerWithEmail(email, _passwordController.text);
      } else {
        await firebaseService.signInWithEmail(email, _passwordController.text);
      }
    } catch (e) {
      setState(() => _errorMessage = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  Future<void> _social(SocialProvider provider) async {
    if (_isLoading || _socialBusy != null) return;
    setState(() {
      _socialBusy = provider;
      _errorMessage = null;
    });
    try {
      await ref.read(firebaseServiceProvider).signInWithSocial(provider);
    } catch (e) {
      final message = socialSignInError(e, provider);
      if (mounted && message != null) setState(() => _errorMessage = message);
    } finally {
      if (mounted) setState(() => _socialBusy = null);
    }
  }

  Future<void> _forgotPassword() async {
    final email = _emailController.text.trim();
    if (email.isEmpty) {
      setState(() => _errorMessage = 'Enter your email above first, then tap "Forgot password?"');
      return;
    }
    try {
      await ref.read(firebaseAuthProvider).sendPasswordResetEmail(email: email);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Password reset email sent to $email')));
      }
    } catch (e) {
      setState(() => _errorMessage = e.toString().replaceFirst('Exception: ', ''));
    }
  }

  Widget _modeTabs() {
    Widget tab(String label, bool signUp) {
      final selected = _isRegistering == signUp;
      return Expanded(
        child: GestureDetector(
          onTap: () => setState(() {
            _isRegistering = signUp;
            _errorMessage = null;
          }),
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 180),
            height: 48,
            alignment: Alignment.center,
            decoration: BoxDecoration(gradient: selected ? AppColors.buttonGradient : null, borderRadius: BorderRadius.circular(24)),
            child: Text(label,
                style: TextStyle(color: selected ? AppColors.onAccent : AppColors.textSecondary, fontSize: 16, fontWeight: selected ? FontWeight.w700 : FontWeight.w500)),
          ),
        ),
      );
    }

    return Container(
      padding: const EdgeInsets.all(4),
      decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(28), border: Border.all(color: AppColors.border)),
      child: Row(children: [tab('Log In', false), tab('Sign Up', true)]),
    );
  }

  InputDecoration _field(String hint, IconData icon, {Widget? suffix}) => InputDecoration(
        hintText: hint,
        prefixIcon: Icon(icon, color: AppColors.textMuted),
        suffixIcon: suffix,
        filled: true,
        fillColor: AppColors.surface,
        contentPadding: const EdgeInsets.symmetric(vertical: 18),
        enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(18), borderSide: BorderSide(color: AppColors.border)),
        focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(18), borderSide: BorderSide(color: AppColors.accentText)),
      );

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Stack(
        children: [
          const Positioned.fill(child: GeoMeshBackground()),
          SafeArea(
            child: Center(
              child: SingleChildScrollView(
                padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 16),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 420),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (GoRouter.maybeOf(context)?.canPop() ?? false)
                        Align(
                          alignment: Alignment.centerLeft,
                          child: IconButton(icon: const Icon(Icons.arrow_back_ios_new_rounded), onPressed: () => context.pop()),
                        ),
                      const AroLogoMark(size: 72),
                      const SizedBox(height: 10),
                      Text('ARO AI', style: TextStyle(color: AppColors.textPrimary, fontSize: 32, fontWeight: FontWeight.w800, letterSpacing: 1)),
                      const SizedBox(height: 18),
                      ShaderMask(
                        shaderCallback: (r) => LinearGradient(colors: [AppColors.accentText, AppColors.textPrimary]).createShader(r),
                        child: Text(_isRegistering ? 'Create your account' : 'Welcome Back',
                            style: const TextStyle(color: Colors.white, fontSize: 30, fontWeight: FontWeight.w800)),
                      ),
                      const SizedBox(height: 6),
                      Text(_isRegistering ? 'Start creating with ARO AI' : 'Log in to your ARO AI account',
                          style: TextStyle(color: AppColors.textSecondary, fontSize: 16)),
                      const SizedBox(height: 24),
                      _modeTabs(),
                      const SizedBox(height: 20),
                      TextField(
                        controller: _emailController,
                        keyboardType: TextInputType.emailAddress,
                        autofillHints: const [AutofillHints.email],
                        decoration: _field('Email', Icons.mail_outline_rounded),
                      ),
                      const SizedBox(height: 14),
                      TextField(
                        controller: _passwordController,
                        obscureText: _obscurePassword,
                        autofillHints: [_isRegistering ? AutofillHints.newPassword : AutofillHints.password],
                        onSubmitted: (_) => _submit(),
                        decoration: _field(
                          'Password',
                          Icons.lock_outline_rounded,
                          suffix: IconButton(
                            icon: Icon(_obscurePassword ? Icons.visibility_outlined : Icons.visibility_off_outlined, color: AppColors.textMuted),
                            onPressed: () => setState(() => _obscurePassword = !_obscurePassword),
                          ),
                        ),
                      ),
                      if (!_isRegistering)
                        Align(
                          alignment: Alignment.centerRight,
                          child: TextButton(
                            onPressed: _forgotPassword,
                            child: Text('Forgot password?', style: TextStyle(color: AppColors.accentText, fontWeight: FontWeight.w600)),
                          ),
                        )
                      else
                        const SizedBox(height: 16),
                      if (_errorMessage != null) ...[
                        Text(_errorMessage!, style: TextStyle(color: AppColors.error, fontSize: 13), textAlign: TextAlign.center),
                        const SizedBox(height: 12),
                      ],
                      SizedBox(
                        width: double.infinity,
                        child: GradientButton(label: _isRegistering ? 'Create Account' : 'Log In', loading: _isLoading, onPressed: _submit),
                      ),
                      const SizedBox(height: 12),
                      LegalLinks(
                        lead: _isRegistering ? 'By creating an account you agree to the' : 'By continuing you agree to the',
                        onTerms: () => showTermsSheet(context, ref, 'aro-ai-terms', readOnly: true),
                        onPrivacy: () => showTermsSheet(context, ref, 'aro-privacy', readOnly: true),
                      ),
                      const SizedBox(height: 18),
                      Row(
                        children: [
                          Expanded(child: Divider(color: AppColors.border)),
                          Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 12),
                            child: Text('Or continue with', style: Theme.of(context).textTheme.bodyMedium),
                          ),
                          Expanded(child: Divider(color: AppColors.border)),
                        ],
                      ),
                      const SizedBox(height: 16),
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                        children: [
                          for (final (provider, icon) in const [
                            (SocialProvider.google, Icons.g_mobiledata_rounded),
                            (SocialProvider.apple, Icons.apple_rounded),
                            (SocialProvider.microsoft, Icons.window_rounded),
                            (SocialProvider.github, Icons.code_rounded),
                          ])
                            _SocialButton(
                              icon: icon,
                              name: provider.label,
                              busy: _socialBusy == provider,
                              onTap: () => _social(provider),
                            ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _SocialButton extends StatelessWidget {
  final IconData icon;
  final String name;
  final bool busy;
  final VoidCallback onTap;
  const _SocialButton({required this.icon, required this.name, required this.busy, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: 'Continue with $name',
      child: Tooltip(
        message: 'Continue with $name',
        child: InkWell(
          key: ValueKey('social-$name'),
          borderRadius: BorderRadius.circular(18),
          onTap: busy ? null : onTap,
          child: Container(
            width: 64,
            height: 56,
            decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(18), border: Border.all(color: AppColors.border)),
            alignment: Alignment.center,
            child: busy
                ? SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: AppColors.accentText))
                : Icon(icon, color: AppColors.textPrimary, size: 28),
          ),
        ),
      ),
    );
  }
}

/// "By continuing you agree to the Terms of service and acknowledge the Privacy policy", with both as links.
class LegalLinks extends StatelessWidget {
  final String lead;
  final VoidCallback onTerms;
  final VoidCallback onPrivacy;
  const LegalLinks({super.key, required this.lead, required this.onTerms, required this.onPrivacy});

  @override
  Widget build(BuildContext context) {
    final base = TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.4);
    final link = TextStyle(color: AppColors.accentText, fontSize: 12, fontWeight: FontWeight.w600);
    Widget l(String text, VoidCallback onTap, Key key) => InkWell(key: key, onTap: onTap, child: Text(text, style: link));
    return Wrap(
      alignment: WrapAlignment.center,
      crossAxisAlignment: WrapCrossAlignment.center,
      spacing: 4,
      children: [
        Text(lead, style: base),
        l('Terms of service', onTerms, const ValueKey('legal-terms')),
        Text('and the', style: base),
        l('Privacy policy', onPrivacy, const ValueKey('legal-privacy')),
        SizedBox(width: double.infinity, child: Text('ARO AI is for people 18 and older.', textAlign: TextAlign.center, style: base)),
      ],
    );
  }
}
