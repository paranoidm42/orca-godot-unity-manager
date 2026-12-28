using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEngine;
using System;
using System.IO;
using System.Linq;

namespace OrcaUnityBuilder
{
    public static class BuildCommand
    {
        public static void Run()
        {
            Application.SetStackTraceLogType(LogType.Log, StackTraceLogType.None);
            try
            {
                string outPath = null, format = null, version = null, codeStr = null;
                bool dev = false;
                var argv = Environment.GetCommandLineArgs();
                for (int i = 0; i < argv.Length; i++)
                {
                    switch (argv[i])
                    {
                        case "-ubOut": if (i + 1 < argv.Length) outPath = argv[++i]; break;
                        case "-ubFormat": if (i + 1 < argv.Length) format = argv[++i]; break;
                        case "-ubDev": if (i + 1 < argv.Length) dev = argv[++i] == "1"; break;
                        case "-ubVersion": if (i + 1 < argv.Length) version = argv[++i]; break;
                        case "-ubCode": if (i + 1 < argv.Length) codeStr = argv[++i]; break;
                    }
                }

                if (string.IsNullOrEmpty(outPath)) { Fail("exception", "Missing required -ubOut <path>."); return; }
                if (format != "apk" && format != "aab" && format != "web") { Fail("exception", "Missing or invalid -ubFormat (expected apk|aab|web)."); return; }

                int? code = null;
                if (codeStr != null)
                {
                    if (!int.TryParse(codeStr, out int n) || n <= 0) { Fail("exception", "Invalid -ubCode: " + codeStr); return; }
                    code = n;
                }

                BuildTarget target;
                BuildTargetGroup group;
                if (format == "web") { target = BuildTarget.WebGL; group = BuildTargetGroup.WebGL; }
                else { target = BuildTarget.Android; group = BuildTargetGroup.Android; }

                if (!BuildPipeline.IsBuildTargetSupported(group, target)) { Fail("module-missing", target + " Build Support is not installed for this Unity version."); return; }

                var scenes = EditorBuildSettings.scenes.Where(s => s.enabled && !string.IsNullOrEmpty(s.path)).Select(s => s.path).ToArray();
                if (scenes.Length == 0) { Fail("no-scenes", "No enabled scenes in Build Settings / Build Profiles scene list."); return; }

                if (format == "apk" || format == "aab")
                {
                    EditorUserBuildSettings.buildAppBundle = format == "aab";
                    if (!string.IsNullOrEmpty(version)) PlayerSettings.bundleVersion = version;
                    if (code.HasValue) PlayerSettings.Android.bundleVersionCode = code.Value;
                    var ksPass = Environment.GetEnvironmentVariable("UB_KEYSTORE_PASS");
                    if (!string.IsNullOrEmpty(ksPass)) PlayerSettings.Android.keystorePass = ksPass;
                    var kaPass = Environment.GetEnvironmentVariable("UB_KEYALIAS_PASS");
                    if (!string.IsNullOrEmpty(kaPass)) PlayerSettings.Android.keyaliasPass = kaPass;
                    var appId = PlayerSettings.GetApplicationIdentifier(NamedBuildTarget.Android);
                    Debug.Log("[UnityBuilder] APPID=" + appId);
                }
                else
                {
                    if (!string.IsNullOrEmpty(version)) PlayerSettings.bundleVersion = version;
                }

                if (format == "web") Directory.CreateDirectory(outPath);
                else { var parent = Path.GetDirectoryName(outPath); if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent); }

                var options = new BuildPlayerOptions
                {
                    scenes = scenes,
                    locationPathName = outPath,
                    target = target,
                    targetGroup = group,
                    options = dev ? BuildOptions.Development : BuildOptions.None
                };
                BuildReport report = BuildPipeline.BuildPlayer(options);
                if (report.summary.result == BuildResult.Succeeded)
                {
                    // totalSize counts everything Unity produced, not the finished package.
                    long bytes = File.Exists(outPath) ? new FileInfo(outPath).Length : (long)report.summary.totalSize;
                    Debug.Log($"[UnityBuilder] RESULT ok=1 output={outPath} bytes={bytes}");
                    EditorApplication.Exit(0);
                    return;
                }
                Fail("build-failed", $"Build result {report.summary.result}, {report.summary.totalErrors} error(s).");
            }
            catch (Exception e)
            {
                Fail("exception", e.GetType().Name + ": " + e.Message);
            }
        }

        static void Fail(string code, string text)
        {
            Debug.LogError($"[UnityBuilder] ERROR {code}: {text}");
            EditorApplication.Exit(1);
        }
    }
}
