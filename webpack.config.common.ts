import { Configuration, ProvidePlugin, WebpackPluginInstance } from 'webpack';
import HtmlWebpackPlugin from 'html-webpack-plugin';
import CopyWebpackPlugin from 'copy-webpack-plugin';
import DotenvWebpackPlugin from 'dotenv-webpack';
import ProgressBarPlugin from 'progress-bar-webpack-plugin';
import ConfigWebpackPlugin from './scripts/ConfigWebpackPlugin';
import path from 'path';
import pkg from './package.json';
import './scripts/loadEnv';

const config: Configuration = {
  entry: { app: './src/index.ts' },
  target: ['web', 'es5'],
  module: {
    rules: [
      {
        test: /\.(ts|tsx|js|jsx|mjs|cjs)$/i,
        use: 'babel-loader'
      }
    ]
  },
  resolve: {
    extensions: ['.tsx', '.ts', '.js', '.jsx'],
    alias: {
      '@': path.resolve(__dirname, './src'),

    }
  },
  optimization: {
    splitChunks: false,
  },

  plugins: [
    new HtmlWebpackPlugin({
      template: './src/index.html',
      inject: true,
      templateParameters: {
        __BUILD_DATE__: new Date().toISOString(),
        title: pkg.name,
      },
      meta: {
        // Basic SEO
        siteName: pkg.name,
        title: pkg.name,
        description: pkg.description,

        // Mobile and browser
        viewport: 'width=device-width, initial-scale=1.0',
        "theme-color": '#ff003c',
        "color-scheme": 'dark',
        "application-name": pkg.name,

        // Icons
        favicon: 'react.svg',

        // Additional metadata
        language: 'en',
        charset: 'UTF-8',
      },
      minify: {
        collapseWhitespace: true,
        removeComments: true,
        removeRedundantAttributes: true,
        removeEmptyAttributes: true,
        minifyCSS: true,
        minifyJS: true
      },
    }),
    new ProvidePlugin({
      React: 'react'
    }),
    new CopyWebpackPlugin({
      patterns: [{ from: 'public' }]
    }),
    new DotenvWebpackPlugin({
      defaults: true,
      allowEmptyValues: true,
      safe: true,
      systemvars: true
    }),
    new ProgressBarPlugin() as WebpackPluginInstance
  ]
};

export default config;
